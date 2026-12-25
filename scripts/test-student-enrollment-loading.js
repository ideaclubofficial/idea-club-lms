const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const start = html.indexOf('    async function loadCourseEnrollmentsForStudentPage(');
const end = html.indexOf('    async function loadGradePromotionPreview(', start);

test('the student roster archives and restores the original document without changing its course or identities', async () => {
  const start = html.indexOf('    async function setAdminStudentArchived(');
  const end = html.indexOf('    function clearStudentForm(', start);
  const student = { id: 's1', authUid: 'u1', memberId: 'm1', courseId: 'math', learningStatus: 'พักเรียน', status: 'active' };
  const registry = { ...student };
  const patched = [];
  const messages = [];
  const context = {
    students: [student], firebaseReady: true, firebaseUser: { uid: 'admin' },
    studentDataSessionVersion: 1, hasPermission: () => true, confirm: () => true,
    getStudentRecordDocId: s => s?.id, getStudentDisplayName: s => s.memberId,
    getStudentLearningStatus: s => s.learningStatus,
    normalizeStudentAccountStatus: s => s.learningStatus === 'ลาออก' ? 'inactive' : 'active',
    getThaiMonthFromDate: () => 'พฤศจิกายน 2569', getLocalDateString: () => '2026-11-30',
    firebase: { firestore: { FieldValue: { serverTimestamp: () => 123 } } },
    db: {
      collection: name => ({ doc: id => name + '/' + id }),
      runTransaction: task => task({
        get: async ref => {
          assert.equal(ref, 'students/s1');
          return { exists: true, data: () => ({ ...registry }) };
        },
        update: (ref, patch) => {
          assert.equal(ref, 'students/s1');
          patched.push(patch);
          Object.assign(registry, patch);
        }
      })
    },
    mergeStudentEntityRecords: ([saved]) => Object.assign(student, saved),
    rebuildStudentLookupMap() {}, invalidateAdminStudentPages() {}, renderAdminStudents() {},
    renderAdminDashboard() {}, addActivityLog() {}, markFirestoreQuotaExceeded() {},
    alert: message => messages.push(message)
  };
  vm.createContext(context);
  vm.runInContext(html.slice(start, end), context);
  await context.setAdminStudentArchived('s1', 'true');
  await context.setAdminStudentArchived('s1', 'true');
  assert.equal(registry.learningStatus, 'ลาออก');
  assert.equal(registry.courseId, 'math');
  assert.equal(patched.length, 1);
  await context.setAdminStudentArchived('s1', 'false');
  assert.equal(student.archived, false);
  assert.equal(registry.learningStatus, 'พักเรียน');
  assert.equal(registry.memberId, 'm1');
  assert.equal(registry.authUid, 'u1');
  assert.equal(registry.courseId, 'math');
  assert.equal(patched.length, 2);
  assert.match(messages.at(-1), /เปิดใช้งานนักเรียนอีกครั้งสำเร็จ/);

  Object.assign(registry, { archived: true, learningStatus: 'ลาออก', courseId: null, withdrawnCourseId: 'legacy-math', withdrawnCourse: 'Math' });
  await context.setAdminStudentArchived('s1', 'false');
  assert.equal(registry.learningStatus, 'เรียนอยู่');
  assert.equal(registry.courseId, 'legacy-math');
  assert.equal(registry.authUid, 'u1');
});

test('queued Auth cleanup skips archived students and follows legacy profile links', async () => {
  const functions = fs.readFileSync(path.join(__dirname, '../functions/index.js'), 'utf8');
  const start = functions.indexOf('async function shouldSkipAuthCleanup(');
  const end = functions.indexOf('\n}', start) + 2;
  const snapshot = data => ({ exists: !!data, data: () => data });
  const profile = { role: 'student', linkedStudentIds: ['legacy-doc'] };
  const documents = { users: { u1: profile }, students: { 'legacy-doc': { archived: true } }, teachers: {} };
  const context = vm.createContext({
    db: {
      collection: name => ({
        doc: id => ({ get: async () => snapshot(documents[name][id]) }),
        where: (field, op, value) => {
          const docs = Object.values(documents[name]).filter(doc => doc[field] === value).map(snapshot);
          const query = { limit: () => query, get: async () => ({ docs, empty: !docs.length }) };
          return query;
        }
      })
    }
  });
  vm.runInContext(functions.slice(start, end), context);
  assert.match(await context.shouldSkipAuthCleanup('u1', 'staff'), /ยังผูกกับข้อมูลนักเรียน/);
  documents.students['legacy-doc'] = { deleted: true };
  assert.equal(await context.shouldSkipAuthCleanup('u1', 'staff'), '');
  documents.students['legacy-uid-only'] = { uid: 'u1', archived: false };
  assert.match(await context.shouldSkipAuthCleanup('u1', 'staff'), /ยังผูกกับข้อมูลนักเรียน/);
});

function setup(failField) {
  const requests = [], pending = [];
  const student = { id: 's1', authUid: 'u1', memberId: 'm1', name: 'นักเรียน' };
  const context = {
    db: { collection: () => ({ where(field, op, values) {
      return { get() { requests.push({ field, values }); return new Promise((resolve, reject) => pending.push({ field, resolve, reject })); } };
    } }) },
    getStudentIdentityKeys: s => [s.id, s.memberId],
    enrollmentBelongsToStudent: (enrollment, s) => enrollment.studentId === s.id,
    firebaseSnapshotItems: snapshot => snapshot.items,
    markFirestoreQuotaExceeded() {}, console: { warn() {} }
  };
  vm.createContext(context);
  vm.runInContext(html.slice(start, end), context);
  return { context, student, requests, pending, failField };
}

test('legacy enrollment identity queries overlap and deduplicate results', async () => {
  const h = setup();
  const task = h.context.loadCourseEnrollmentsForStudentPage([h.student]);
  assert.equal(h.requests.length, 5, 'independent identity queries start together');
  for (const request of h.pending) request.resolve({ items: [{ id: 'e1', studentId: 's1' }] });
  const result = await task;
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'e1');
});

test('a failed identity query does not silently present a partial enrollment list', async () => {
  const h = setup();
  const task = h.context.loadCourseEnrollmentsForStudentPage([h.student]);
  for (const request of h.pending) {
    if (request.field === 'memberId') request.reject(new Error('offline'));
    else request.resolve({ items: [] });
  }
  await assert.rejects(task, /offline/);
});

test('default student pagination advances by the same 20 records that are displayed', async () => {
  const sourceStart = html.indexOf('    function getAdminStudentCenter(');
  const sourceEnd = html.indexOf('    function scheduleAdminStudentServerLoad(', sourceStart);
  const docs = Array.from({ length: 45 }, (_, i) => ({ id: String(i).padStart(2, '0'), data: () => ({ name: 'student' }) }));
  const c = {
    isQuotaOptimizedLoadingEnabled: () => true, isStudentSearchIndexEnabled: () => false,
    firebaseReady: true, firebase: { firestore: { FieldPath: { documentId: () => '__name__' } } },
    db: { collection: () => { let limit = 0, after = null; const query = {
      orderBy: () => query, limit: n => { limit = n; return query; }, startAfter: d => { after = d; return query; },
      get: async () => { const begin = after ? docs.indexOf(after) + 1 : 0; const page = docs.slice(begin, begin + limit); return { docs: page, size: page.length }; }
    }; return query; } },
    getElement: () => null,
    firebaseUser: {uid:'admin'}, studentDataSessionVersion: 1, isStaffTabVisible:()=>true, canUseAdminTabOperation:()=>true,
    getVisibleAdminStudents: rows=>rows, firestoreQuotaBlocked:false, STAFF_PAGE_CACHE_MS:300000,
    firebaseSnapshotItems: snapshot => snapshot.docs.map(d => ({ firebaseDocId: d.id })),
    loadCourseEnrollmentsForStudentPage: async () => [], mergeStudentEntityRecords() {}, mergeCourseEnrollmentEntityRecords() {},
    getStudentEntityKey: s => s.firebaseDocId, getCourseEnrollmentEntityKey: e => e.id,
    rebuildStudentLookupMap() {}, renderAdminStudents() {}, markFirestoreQuotaExceeded() {}, console,
    adminStudentPerPage: 20, adminStudentCurrentPage: 1, adminStudentServerLoadTimer:null, clearTimeout,
    adminStudentServerState: { key: '', page: 1, view: null, pending: null, pageCache: new Map() }
  };
  vm.createContext(c); vm.runInContext(html.slice(sourceStart, sourceEnd), c);
  const seen = [];
  for (let page = 0; page < 3; page++) {
    assert.equal(await c.loadAdminStudentServerPage(page ? 1 : 0), true);
    seen.push(...c.adminStudentServerState.view.studentIds);
  }
  assert.deepEqual(seen, docs.map(d => d.id));
  assert.equal(c.adminStudentServerState.view.hasMore, false);
});

test('student search handles Enter once, cancels debounce and respects IME composition', () => {
  const input = html.match(/<input id="studentSearchKeyword"[^>]*>/)[0];
  const handler = input.match(/onkeydown="([^"]+)"/)[1];
  const source = html.slice(html.indexOf('    function handleAdminStudentSearchKey('),
    html.indexOf('    function scheduleAdminStudentServerLoad('));
  let loads = 0, prevented = 0;
  const context = vm.createContext({
    adminStudentServerLoadTimer: 123,
    clearTimeout(timer) { assert.equal(timer, 123); },
    isQuotaOptimizedLoadingEnabled: () => true,
    loadAdminStudentServerPage(direction) { assert.equal(direction, 0); loads++; }
  });
  vm.runInContext(source, context);
  const press = vm.runInContext('(event) => { ' + handler + ' }', context);
  const enter = { key: 'Enter', preventDefault() { prevented++; } };
  press({ ...enter, key: 'a' });
  press({ ...enter, isComposing: true });
  press({ ...enter, repeat: true });
  assert.equal(loads, 0);
  assert.equal(context.adminStudentServerLoadTimer, 123);
  press(enter);
  assert.equal(prevented, 1);
  assert.equal(loads, 1);
  assert.equal(context.adminStudentServerLoadTimer, null);
});
