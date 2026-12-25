const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {
  buildStudentSearchIndex,
  getEnrollmentSearchText,
  getSearchToken,
  normalizeSearchText,
} = require('../functions/student-search-index');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');

test('Thai and numeric substring search tokens are deterministic', () => {
  const enrollmentTexts = { e1: getEnrollmentSearchText({ courseName: 'คณิตศาสตร์ ม.2', courseStatus: 'อนุมัติแล้ว' }) };
  const index = buildStudentSearchIndex('s1', {
    name: 'เด็กชาย สมชาย ใจดี', nickname: 'ชาย', phone: '081-234-5678', memberId: 'IC-001', grade: 'ม.2',
  }, enrollmentTexts);
  assert.ok(index.normalizedText.includes(normalizeSearchText('สมชาย')));
  assert.ok(index.searchTokens.includes(getSearchToken('มชาย')));
  assert.ok(index.searchTokens.includes(getSearchToken('1234')));
  assert.ok(index.normalizedText.includes('คณิตศาสตร์'));
});

test('online exam remote autosave is capped to a 120-second changed-only cadence', () => {
  assert.match(html, /onlineExamSaveDraft\(\{ remote: false \}\)/);
  assert.match(html, /draftHash === onlineExamLastRemoteDraftHash/);
  assert.match(html, /\}, 120000\);/);
  const intervalWrites = Math.floor((15 * 60) / 120);
  const maximumWrites = 1 + intervalWrites + 1 + 1; // initial + interval + hidden + pre-submit
  assert.ok(maximumWrites <= 10, String(maximumWrites));
});

test('quota optimized Dashboard never opens finance listeners and finance subscribes only to requested collections', () => {
  assert.match(html, /STUDENT_HOME_REALTIME_COLLECTIONS = \['courseEnrollments', 'payments'\]/);
  assert.match(html, /quotaOptimizedLoadingDisabled/);
  const finance = html.slice(html.indexOf('    function startAdminPaymentDataListeners('), html.indexOf('    function scheduleStudentRealtimeRefresh('));
  assert.match(finance, /\(options\.collections \|\| \[\]\)\.forEach/);
  assert.match(finance, /query: db.collection\(name\)/);
  assert.doesNotMatch(finance, /\.limit\(|\.orderBy\(|\.where\(/);
  assert.match(html, /function renderAdminTabContent\(tabId\) \{\s*retainAdminPaymentDataListeners\(getStaffTabCollections\(tabId\)\)/);
  assert.match(html, /const QUOTA_OPTIMIZED_STAFF_TAB_DATA = \{\s*'admin-dashboard': \[\]/);
  assert.match(html, /const financeSnapshot = name === 'receipts' \|\| name === 'paymentMonths'/);
  for (const collection of ['students', 'teachers', 'courses', 'courseEnrollments', 'payments', 'receipts', 'paymentBundles']) {
    assert.match(html, new RegExp(collection + ":[\\s\\S]{0,120}limit:"), collection);
  }
});

test('Dashboard aggregates use authenticated Firestore REST and distinguish quota errors from zero', async () => {
  const start = html.indexOf('    async function getFirestoreCount(');
  const end = html.indexOf('    async function loadAdminDashboardQuotaSummary(', start);
  let request;
  const context = {
    firebase: { app: () => ({ options: { projectId: 'demo-project' } }) },
    fetch: async (url, options) => {
      request = { url, ...options, body: JSON.parse(options.body) };
      return { ok: true, json: async () => [{ readTime: 'now' }, { result: { aggregateFields: { total: { integerValue: '0' } } } }] };
    }
  };
  vm.createContext(context);
  vm.runInContext(html.slice(start, end), context);
  assert.equal(await context.getFirestoreCount('students', 'deleted', false, 'test-token'), 0);
  assert.match(request.url, /demo-project.*runAggregationQuery$/);
  assert.equal(request.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(request.body.structuredAggregationQuery.structuredQuery.where.fieldFilter.value, { booleanValue: false });
  context.fetch = async () => ({ ok: false, status: 429 });
  await assert.rejects(context.getFirestoreCount('students', 'deleted', false, 'test-token'), { code: 'resource-exhausted' });
});

test('Spark plan defaults to bounded loading while search index remains separately gated', () => {
  const start = html.indexOf('    function isQuotaOptimizedLoadingEnabled(');
  const end = html.indexOf('    function firebaseSnapshotItems(', start);
  const context = { systemSettings: {} };
  vm.createContext(context);
  vm.runInContext(html.slice(start, end), context);
  assert.equal(context.isQuotaOptimizedLoadingEnabled(), true);
  assert.equal(context.isStudentSearchIndexEnabled(), false);
  context.systemSettings.quotaOptimizedLoadingDisabled = true;
  assert.equal(context.isQuotaOptimizedLoadingEnabled(), false);
  context.systemSettings.quotaOptimizedLoadingDisabled = false;
  context.systemSettings.studentSearchIndexVersion = 1;
  assert.equal(context.isQuotaOptimizedLoadingEnabled(), true);
  assert.equal(context.isStudentSearchIndexEnabled(), true);
  assert.match(html, /function readAdminStudentBatch[\s\S]*orderBy\(firebase\.firestore\.FieldPath\.documentId\(\)\)\.limit\(limit\)/);
  for (const field of ['studentId', 'authUid', 'memberId', 'studentName']) {
    assert.match(html, new RegExp(field + ': \\[\\]'), field);
  }
  assert.match(html, /function loadAdminCourseEnrollmentStudents\(\)[\s\S]*FieldPath\.documentId\(\)\)\.limit\(50\)/);
  assert.match(html, /function renderAdminCourseEnrollmentSection\(\)[\s\S]*adminCourseEnrollmentServerState\.ready/);
  assert.match(html, /const studentEntityCache = new Map\(\)/);
  assert.match(html, /state\.pageCache\.set\(pageCacheKey/);
  const studentLoader = html.slice(html.indexOf('    async function loadAdminStudentServerPage('), html.indexOf('    function scheduleAdminStudentServerLoad('));
  assert.doesNotMatch(studentLoader, /replaceArray\(students|replaceArray\(courseEnrollments/);
  assert.match(studentLoader, /mergeStudentEntityRecords\(loadedStudents\)/);
});

test('new activity logs explicitly skip the existence read', () => {
  assert.match(html, /setFirebaseDocument\('activityLogs', item, \{ assumeNew: true \}\)/);
});

test('attendance loads the complete day roster without replacing the shared student cache', () => {
  const start = html.indexOf('    async function loadAttendanceRosterForDate(');
  const end = html.indexOf('    function getAttendanceRosterStudents(', start);
  const loader = html.slice(start, end);
  assert.match(loader, /getAttendanceCoursesForDate\(targetDate\)/);
  assert.match(loader, /readScopedCourseRoster\(dayCourses, isCurrent, false\)/);
  assert.doesNotMatch(loader, /getFirebaseCollection\('students'|where\('grade'/);
  assert.match(loader, /mergeStudentEntityRecords\(loadedStudents\)/);
  assert.doesNotMatch(loader, /replaceArray\(students/);
  assert.match(html, /function syncPickupListFromStudents\(\)[\s\S]*getAttendanceRosterStudents\(\)\.forEach/);
  assert.match(html, /'teacher-attendance': \['attendanceHistory'\]/);
});

function quotaContext(names, globals) {
  const context = vm.createContext(globals);
  for (const name of names) {
    const start = new RegExp('^    (?:async )?function ' + name + '\\(', 'm').exec(html).index;
    vm.runInContext(html.slice(start, html.indexOf('\n    }', start) + 6), context);
  }
  return context;
}

function courseFixture(size, metadata = {}) {
  const reads = [];
  const doc = id => ({ id, exists: true, data: () => ({grade: 'ม.1'}) });
  const query = limit => ({
    where: () => query(size),
    limit: n => query(n),
    get: async () => {
      const docs = Array.from({length: Math.min(size, limit)}, (_, i) => doc('c' + i));
      reads.push(...docs.map(d => d.id));
      return {docs, metadata};
    },
    doc: id => ({get: async () => { reads.push(id); return doc(id); }})
  });
  const c = quotaContext(['getStudentRelevantCourses','readStudentLearningCourses','firebaseSnapshotItems'], {
    firebaseUser: {uid:'account'}, studentDataSessionVersion: 1, courseEnrollments: [{ courseId:'c2' }],
    isQuotaOptimizedLoadingEnabled: () => true, studentLearningCourseCache: new Map(),
    db: {collection: () => query(size)}, rememberFirebaseDocumentSnapshot() {}, markFirestoreQuotaExceeded() {}
  });
  return {c, reads};
}

test('home and online learning read 20 course docs once and preserve enrollment order', async () => {
  const {c, reads} = courseFixture(20);
  const home = await c.getStudentRelevantCourses([{grade:'ม.1',courseId:'c1'}], {});
  assert.deepEqual(Array.from(home.slice(0,2), row => row.firebaseDocId), ['c1','c2']);
  assert.equal((await c.readStudentLearningCourses('ม.1')).length, 20);
  assert.equal(reads.length, 20);
});

test('capped and offline grade results never mask missing enrollments or seed a complete grade cache', async () => {
  for (const [size, metadata] of [[51,{}],[10,{fromCache:true}],[10,{hasPendingWrites:true}]]) {
    const {c, reads} = courseFixture(size, metadata);
    const home = await c.getStudentRelevantCourses([{grade:'ม.1',courseId:'outside'}], {});
    assert.ok(home.some(row => row.firebaseDocId === 'outside'));
    assert.equal(c.studentLearningCourseCache.size, 0);
    assert.ok(reads.includes('outside'));
    assert.equal((await c.readStudentLearningCourses('ม.1')).length, size);
  }
});

test('changing local search text four times reuses five 20-document candidate batches and bypasses cache for export', async () => {
  let reads = 0;
  const c = quotaContext(['readAdminStudentBatch','readAdminStudentMatches'], {
    adminStudentPerPage:20, firestoreQuotaBlocked:false,
    firebase:{firestore:{FieldPath:{documentId:()=> '__name__'}}},
    db:{collection:()=>{
      let cursor=0;
      const q={orderBy:()=>q,limit:()=>q,startAfter:d=>{cursor=d.id;return q;},
        get:async()=>{reads++;return {docs:cursor>=100?[]:Array.from({length:20},(_,i)=>({id:cursor+i+1}))};}};
      return q;
    }},
    firebaseSnapshotItems:s=>s.docs, adminStudentMatchesCenter:()=>true, getVisibleAdminStudents:()=>[],
    loadCourseEnrollmentsForStudentPage:async()=>[]
  });
  const cache = new Map();
  const filter = {grade:'ทั้งหมด',courseStatus:'ทั้งหมด',payment:'ทั้งหมด',learningStatus:'ทั้งหมด',overdue:'ทั้งหมด'};
  for (const keyword of ['j','jo','joe','joey']) {
    await c.readAdminStudentMatches({...filter,keyword},null,()=>true,false,cache);
  }
  assert.equal(reads,5);
  await c.readAdminStudentMatches(filter,null,()=>true,true,cache);
  assert.equal(reads,11);
});

test('attendance history queries exactly one date and cannot save after a competing change', async () => {
  const filters=[];
  const q={where:(...args)=>{filters.push(args);return q;},get:async options=>{
    assert.equal(options.source,'server');return {docs:[]};
  }};
  const c=quotaContext(['getFirebaseCollection','verifyAttendanceHistory'], {
    db:{collection:()=>q},firebaseReady:true,firebaseUser:{uid:'staff'},studentDataSessionVersion:1,
    COLLECTION_FETCH_LIMITS:{attendanceHistory:{limit:400}},firestoreQuotaBlocked:false,
    isQuotaOptimizedLoadingEnabled:()=>true, markFirestoreQuotaExceeded(){},
    ensureStaffCollections:async (names,opts)=>assert.ok(opts.force), getPickupDateValue:()=> '2026-12-25',
    isTeacherAttendanceTabActive:()=>true, getSelectedAttendanceGrade:()=> 'ม.1',getSelectedAttendanceCourseId:()=> 'c',
    attendanceDataReadyForChanges:()=>true, findAttendanceHistoryFor:()=>({id:'changed'}),
    renderPickupHistory(){},renderPickupList(){},setAttendanceResult(){}, attendanceEditHistoryId:''
  });
  await c.getFirebaseCollection('attendanceHistory',false,{}, {attendanceDate:'2026-12-25',source:'server'});
  assert.deepEqual(filters,[['date','==','2026-12-25']]);
  assert.equal(await c.verifyAttendanceHistory('2026-12-25','ม.1','c',null),false);
  c.findAttendanceHistoryFor=()=>null;
  assert.equal(await c.verifyAttendanceHistory('2026-12-25','ม.1','c',null),true);
});

test('monitor keeps aggregate counts only, excludes cached documents, and clears on reset', () => {
  const stats = new Map();
  const c = quotaContext(['trackRead','resetReadMonitor'], {
    document:{querySelector:()=>null},pageReadStats:stats, renderReadMonitor(){}
  });
  c.trackRead('teacher-students',{docs:[{id:'sensitive'},{id:'private'}]});
  c.trackRead('teacher-students',{metadata:{fromCache:true},docs:[{}]});
  c.trackRead('teacher-students',null);
  c.trackRead('teacher-students',null,125);
  assert.deepEqual({...stats.get('teacher-students')},{docs:2,hits:2,duration:125});
  c.resetReadMonitor();
  assert.equal(stats.size,0);
});
