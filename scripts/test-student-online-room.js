const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');

function sourceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start);
  if (start === -1 || end === -1) throw new Error(`Source block not found: ${startMarker}`);
  return html.slice(start, end);
}

function setupRooms({ courses = [], rooms = [] } = {}) {
  const context = {
    courses,
    onlineRooms: rooms,
    getCourseLocations: course => Array.isArray(course.locations) ? course.locations : [course.location].filter(Boolean),
    getElement: () => null,
    console,
    Set
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    function normalizeOnlineLocation(', '    function renderOnlineClassCourseSelect('), context);
  return context;
}

function setupDocuments({ courses = [], documents = [] } = {}) {
  const context = {
    courses,
    onlineDocuments: documents,
    normalizeOnlineLocation: value => String(value || '').trim().replace(/\s+/g, ' '),
    getCourseLocations: course => Array.isArray(course.locations) ? course.locations : [course.location].filter(Boolean),
    console,
    Set
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    function getOnlineDocLocation(', '    function onlineDocDateText('), context);
  return context;
}

function setupOnlineScheduleControls() {
  const makeClassList = () => ({
    hidden: false,
    add() { this.hidden = true; },
    toggle(name, force) { if (name === 'hidden') this.hidden = force; }
  });
  const elements = {
    adminOnlineClassLegacyDay: { value: '', dataset: {} },
    adminOnlineClassLegacyTime: { value: '', dataset: {} },
    adminOnlineClassLegacyDayNotice: { textContent: '', classList: makeClassList() },
    adminOnlineClassLegacyTimeNotice: { textContent: '', classList: makeClassList() },
    adminOnlineClassTimeStart: { value: '' },
    adminOnlineClassTimeEnd: { value: '' }
  };
  const boxes = ['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์'].map(value => ({ value, checked: false }));
  const context = {
    getElement: id => elements[id] || null,
    document: {
      querySelectorAll: selector => selector.includes(':checked') ? boxes.filter(box => box.checked) : boxes
    },
    console: { warn() {} }
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    const ONLINE_CLASS_DAY_NAMES', '    function onlineClassGradeChange('), context);
  return { context, elements, boxes };
}

function setupOnlineRoomLineCopy(rooms, clipboardWrite) {
  const state = { copied: '', prompts: [], alerts: [] };
  const context = {
    getAdminOnlineRoomRows: () => rooms,
    navigator: { clipboard: clipboardWrite === null ? null : {
      writeText: async text => {
        if (clipboardWrite instanceof Error) throw clipboardWrite;
        state.copied = text;
      }
    } },
    window: { prompt: (title, text) => state.prompts.push({ title, text }) },
    alert: message => state.alerts.push(message),
    console: { warn() {} }
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    function buildOnlineRoomLineMessage(', '    function renderOnlineClassTable('), context);
  return { context, state };
}

test('shared room is resolved for every center in the grade', () => {
  const shared = { id: 'shared-p4', grade: 'ป.4', location: '', status: 'active', onlineLink: 'https://shared.example' };
  const context = setupRooms({ rooms: [shared] });
  assert.equal(context.resolveOnlineRoom('ป.4', 'ศูนย์ A').id, 'shared-p4');
  assert.equal(context.resolveOnlineRoom('ป.4', 'ศูนย์ B').id, 'shared-p4');
});

test('active center room overrides shared; inactive center room falls back to shared', () => {
  const shared = { id: 'shared', grade: 'ป.5', location: '', status: 'active', onlineLink: 'https://shared.example' };
  const center = { id: 'center', grade: 'ป.5', location: 'ศูนย์ A', status: 'active', onlineLink: 'https://center.example' };
  const context = setupRooms({ rooms: [shared, center] });
  assert.equal(context.resolveOnlineRoom('ป.5', 'ศูนย์ A').id, 'center');
  center.status = 'inactive';
  assert.equal(context.resolveOnlineRoom('ป.5', 'ศูนย์ A').id, 'shared');
});

test('inactive stored room suppresses the matching legacy room', () => {
  const course = { id: 'legacy', grade: 'ป.6', location: 'ศูนย์ A', onlineLink: 'https://legacy.example' };
  const suppressor = { id: 'off', grade: 'ป.6', location: 'ศูนย์ A', status: 'inactive' };
  const context = setupRooms({ courses: [course], rooms: [suppressor] });
  assert.equal(context.resolveOnlineRoom('ป.6', 'ศูนย์ A'), null);
});

test('identical legacy rooms across centers become one shared fallback', () => {
  const courses = [
    { id: 'a', grade: 'ม.1', location: 'ศูนย์ A', onlineLink: 'https://same.example', roomId: 'ROOM' },
    { id: 'b', grade: 'ม.1', location: 'ศูนย์ B', onlineLink: 'https://same.example', roomId: 'ROOM' }
  ];
  const context = setupRooms({ courses });
  const legacy = context.getLegacyOnlineRooms();
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].location, '');
  assert.equal(context.resolveOnlineRoom('ม.1', 'ศูนย์ B').onlineLink, 'https://same.example');
});

test('documents include shared plus matching center and exclude another center', () => {
  const documents = [
    { id: 'all', grade: 'ม.2', location: '', status: 'active', classDate: '2026-11-04' },
    { id: 'a', grade: 'ม.2', location: 'ศูนย์ A', status: 'active', classDate: '2026-11-03' },
    { id: 'b', grade: 'ม.2', location: 'ศูนย์ B', status: 'active', classDate: '2026-11-02' }
  ];
  const context = setupDocuments({ documents });
  assert.deepEqual(Array.from(context.getOnlineDocumentsForTarget('ม.2', 'ศูนย์ A', false), doc => doc.id), ['all', 'a']);
});

test('stored migration shadows legacy document and tombstone suppresses it', () => {
  const course = { id: 'course-a', grade: 'ม.3', location: 'ศูนย์ A', onlineDocs: [{ id: 'old', topic: 'เดิม', classDate: '2026-11-01' }] };
  const migrated = { id: 'new', grade: 'ม.3', location: 'ศูนย์ A', status: 'active', topic: 'ใหม่', classDate: '2026-11-02', legacySourceKey: 'course-a:old' };
  const context = setupDocuments({ courses: [course], documents: [migrated] });
  assert.deepEqual(Array.from(context.getUnifiedOnlineDocuments(false), doc => doc.topic), ['ใหม่']);
  migrated.status = 'deleted';
  migrated.suppressLegacy = true;
  assert.equal(context.getUnifiedOnlineDocuments(false).length, 0);
});

test('student access is grade and center based and blocks paused or withdrawn profiles', () => {
  const context = {
    currentStudent: { grade: 'ม.4', preferredLocation: 'ศูนย์ A', status: 'ปกติ' },
    isStudentLimitedAccess: student => ['พักเรียน', 'ลาออก'].includes(student.status),
    getProfileGrade: () => '',
    normalizeOnlineLocation: value => String(value || '').trim().replace(/\s+/g, ' ')
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    function studentCanAccessOnlineTarget(', '    function openStudentOnlineDocFile('), context);
  assert.equal(context.studentCanAccessOnlineTarget('ม.4', ''), true);
  assert.equal(context.studentCanAccessOnlineTarget('ม.4', 'ศูนย์ A'), true);
  assert.equal(context.studentCanAccessOnlineTarget('ม.4', 'ศูนย์ B'), false);
  assert.equal(context.studentCanAccessOnlineTarget('ม.5', 'ศูนย์ A'), false);
  context.currentStudent.status = 'พักเรียน';
  assert.equal(context.studentCanAccessOnlineTarget('ม.4', 'ศูนย์ A'), false);
  context.currentStudent.status = 'ลาออก';
  assert.equal(context.studentCanAccessOnlineTarget('ม.4', 'ศูนย์ A'), false);
});

test('teacher sees one shared room for duplicate courses in the same grade', () => {
  const sharedRoom = { id: 'shared-m5', grade: 'ม.5', location: '', onlineLink: 'https://shared.example' };
  const context = {
    getElement: () => null,
    getTeacherVisibleCourses: () => [
      { id: 'course-a', grade: 'ม.5', location: 'ศูนย์ A' },
      { id: 'course-b', grade: 'ม.5', location: 'ศูนย์ B' }
    ],
    getCourseLocations: course => [course.location],
    resolveOnlineRoom: () => sharedRoom,
    onlineRoomSignature: room => room.onlineLink
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    function getTeacherVisibleOnlineCourses(', '    function syncTeacherMobileOnlineFilter('), context);
  const targets = context.getTeacherVisibleOnlineCourses();
  assert.equal(targets.length, 1);
  assert.deepEqual(Array.from(targets[0].locations), ['ศูนย์ A', 'ศูนย์ B']);
});

test('Online room LINE message includes useful fields and hides empty fields', () => {
  const { context } = setupOnlineRoomLineCopy([], null);
  const sharedMessage = context.buildOnlineRoomLineMessage({
    grade: 'ป.4',
    location: '',
    onlineClassDay: 'จันทร์ / พุธ',
    onlineClassTime: '16:00–18:30 น.',
    onlineLink: 'https://example.com/room',
    roomId: '',
    roomPassword: 'PASS'
  });
  assert.match(sharedMessage, /📢 ห้องเรียน Online IDEA CLUB/);
  assert.match(sharedMessage, /ระดับชั้น: ป\.4/);
  assert.match(sharedMessage, /ขอบเขต: ใช้ร่วมทุกศูนย์/);
  assert.match(sharedMessage, /วันเรียน: จันทร์ \/ พุธ/);
  assert.match(sharedMessage, /เวลาเรียน: 16:00–18:30 น\./);
  assert.match(sharedMessage, /ลิงก์เข้าห้อง: https:\/\/example\.com\/room/);
  assert.match(sharedMessage, /Password: PASS/);
  assert.doesNotMatch(sharedMessage, /Meeting ID:/);

  const centerMessage = context.buildOnlineRoomLineMessage({ grade: 'ม.1', location: 'ศูนย์ A' });
  assert.match(centerMessage, /ขอบเขต: ศูนย์ A/);
  assert.doesNotMatch(centerMessage, /วันเรียน:|เวลาเรียน:|ลิงก์เข้าห้อง:|Meeting ID:|Password:/);
});

test('Online room LINE copy uses clipboard and falls back to a selectable prompt', async () => {
  const activeRoom = { id: 'active', grade: 'ป.5', status: 'active', onlineLink: 'https://example.com' };
  const clipboardSetup = setupOnlineRoomLineCopy([activeRoom]);
  await clipboardSetup.context.copyOnlineRoomForLine('active');
  assert.match(clipboardSetup.state.copied, /ระดับชั้น: ป\.5/);
  assert.deepEqual(clipboardSetup.state.alerts, ['คัดลอกข้อมูลห้อง Online สำหรับส่ง LINE เรียบร้อย']);
  assert.equal(clipboardSetup.state.prompts.length, 0);

  const fallbackSetup = setupOnlineRoomLineCopy([activeRoom], new Error('denied'));
  await fallbackSetup.context.copyOnlineRoomForLine('active');
  assert.equal(fallbackSetup.state.prompts.length, 1);
  assert.match(fallbackSetup.state.prompts[0].text, /ลิงก์เข้าห้อง: https:\/\/example\.com/);
});

test('inactive Online room cannot be copied for LINE', async () => {
  const setup = setupOnlineRoomLineCopy([{ id: 'inactive', grade: 'ป.6', status: 'inactive' }]);
  await setup.context.copyOnlineRoomForLine('inactive');
  assert.equal(setup.state.copied, '');
  assert.equal(setup.state.prompts.length, 0);
  assert.match(setup.state.alerts[0], /ปิดใช้งาน/);
  assert.match(html, /คัดลอกส่ง LINE<\/button>/);
  assert.match(html, /disabled title="ห้องนี้ปิดใช้งาน"/);
});

test('Online room schedule formats multiple days and a valid time range', () => {
  const { context, elements, boxes } = setupOnlineScheduleControls();
  context.setOnlineClassScheduleControls('จันทร์ / พุธ / เสาร์', '16:00–18:30 น.');
  assert.deepEqual(Array.from(boxes.filter(box => box.checked), box => box.value), ['จันทร์', 'พุธ', 'เสาร์']);
  assert.equal(elements.adminOnlineClassTimeStart.value, '16:00');
  assert.equal(elements.adminOnlineClassTimeEnd.value, '18:30');
  assert.deepEqual({ ...context.readOnlineClassScheduleControls() }, {
    valid: true,
    day: 'จันทร์ / พุธ / เสาร์',
    time: '16:00–18:30 น.'
  });
});

test('Online room schedule rejects incomplete or reversed time ranges', () => {
  const { context } = setupOnlineScheduleControls();
  assert.equal(context.validateOnlineClassTimeRange('16:00', '').valid, false);
  assert.equal(context.validateOnlineClassTimeRange('18:30', '16:00').valid, false);
  assert.equal(context.validateOnlineClassTimeRange('16:00', '16:00').valid, false);
  assert.equal(context.validateOnlineClassTimeRange('16:00', '18:30').valid, true);
});

test('unparseable legacy Online schedule is preserved until controls change', () => {
  const { context, elements, boxes } = setupOnlineScheduleControls();
  context.setOnlineClassScheduleControls('ทุกวันหยุด', 'ช่วงเย็น');
  assert.deepEqual({ ...context.readOnlineClassScheduleControls() }, {
    valid: true,
    day: 'ทุกวันหยุด',
    time: 'ช่วงเย็น'
  });
  boxes.find(box => box.value === 'อาทิตย์').checked = true;
  context.markOnlineClassScheduleChanged('day');
  elements.adminOnlineClassTimeStart.value = '09:00';
  elements.adminOnlineClassTimeEnd.value = '10:30';
  context.markOnlineClassScheduleChanged('time');
  assert.deepEqual({ ...context.readOnlineClassScheduleControls() }, {
    valid: true,
    day: 'อาทิตย์',
    time: '09:00–10:30 น.'
  });
});

test('student desktop and mobile render one room without loading the separate document view', () => {
  const context = {
    escapeHtml: value => String(value),
    actionCall: (name, ...args) => `${name}(${args.join(',')})`,
    renderStudentOnlineDocumentCards: (grade, location) => `<section data-online-documents="true">${grade}|${location}</section>`
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    function renderStudentOnlineRoomCard(', '    function renderStudentOnlineClasses('), context);
  const room = {
    location: '',
    onlineClassDay: 'จันทร์ / พุธ / เสาร์',
    onlineClassTime: '16:00–18:30 น.',
    roomId: 'ROOM-1',
    roomPassword: 'PASS',
    onlineLink: 'https://example.com/room'
  };
  [false, true].forEach(mobile => {
    const output = context.renderStudentOnlineRoomCard('ป.4', 'ศูนย์ A', room, mobile);
    assert.equal((output.match(/data-student-online-room-card="true"/g) || []).length, 1);
    assert.equal((output.match(/data-online-documents="true"/g) || []).length, 0);
    assert.match(output, /จันทร์ \/ พุธ \/ เสาร์/);
    assert.match(output, /16:00–18:30 น\./);
  });
  assert.equal((html.match(/resolveOnlineRoom\(grade, location\)/g) || []).length >= 2, true);
  assert.match(html, /function openOnlineRoomForTarget\(grade, location\)/);
  assert.doesNotMatch(html, /getUniqueStudentOnlineCourses/);
  assert.doesNotMatch(html, /adminOnlineClassShared/);
});

test('student room renderer resolves once and ignores course count', () => {
  const box = { innerHTML: '' };
  let resolveCount = 0;
  const context = {
    currentStudent: { grade: 'ป.4', preferredLocation: 'ศูนย์ A', status: 'ปกติ' },
    getElement: id => id === 'studentOnlineClassList' ? box : null,
    normalizeOnlineLocation: value => String(value || '').trim(),
    isStudentLimitedAccess: () => false,
    resolveOnlineRoom: () => {
      resolveCount += 1;
      return { onlineClassDay: 'จันทร์ / พุธ', onlineClassTime: '16:00–18:00 น.', onlineLink: 'https://example.com' };
    },
    escapeHtml: value => String(value),
    actionCall: () => 'open-room',
    renderStudentOnlineDocumentCards: () => '<section data-online-documents="true"></section>'
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    function renderStudentOnlineRoomCard(', '    function refreshStudentOnDemandFilter('), context);
  context.renderStudentOnlineClasses([
    { id: 'course-1', grade: 'ป.4' },
    { id: 'course-2', grade: 'ป.4' },
    { id: 'historical', grade: 'ป.4', _historicalMedia: true }
  ], 'ป.4');
  assert.equal(resolveCount, 1);
  assert.equal((box.innerHTML.match(/data-student-online-room-card="true"/g) || []).length, 1);
  assert.equal((box.innerHTML.match(/data-online-documents="true"/g) || []).length, 0);
});

test('student document panes render independently of a room and leave view blank while loading', () => {
  const desktop={innerHTML:''}, mobile={innerHTML:''};
  let ready=false;
  const context={
    currentStudent:{grade:'ม.1',preferredLocation:'ศูนย์ A'},
    getStudentLearningScope:()=>({grade:'ม.1',location:'ศูนย์ A',allowed:true}),
    isStudentLearningFeatureReady:()=>ready,
    getElement:id=>id==='studentOnlineDocsList'?desktop:mobile,
    resolveOnlineRoom(){throw new Error('document rendering must not depend on a room');},
    renderStudentOnlineDocumentCards:(grade,location)=>grade+' '+location
  };
  vm.createContext(context);
  vm.runInContext(sourceBetween('    function renderStudentLearningDocuments(', '    function renderStudentOnlineDocumentCards('),context);
  context.renderStudentLearningDocuments();
  assert.equal(desktop.innerHTML,'');
  ready=true;
  context.renderStudentLearningDocuments();
  assert.equal(desktop.innerHTML,'ม.1 ศูนย์ A');
  assert.equal(mobile.innerHTML,desktop.innerHTML);
});
