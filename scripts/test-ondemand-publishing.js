const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const publishAt = Date.parse('2026-12-20T02:30:00Z');
const input = value => ({ value, validity: { badInput: false }, style: {} });

function setup() {
  let now = publishAt - 1000;
  let timer, refreshes = 0;
  const opened = [], alerts = [], writes = [], elements = {};
  let editBody, saveEdit;
  const entitled = [{ id: 'course', grade: 'M3', access: 'On-demand' }];
  const legacy = { id: 'old', grade: 'M3', subject: 'Science', link: 'https://example.com/old' };
  const scheduled = {
    id: 'new', grade: 'M3', subject: 'Science', clipDate: '2026-12-20', publishAt,
    link: 'https://example.com/new', pdfFiles: [{ url: 'https://example.com/doc' }]
  };
  const context = vm.createContext({
    Date: class extends Date { static now() { return now; } },
    window: { open: url => opened.push(url) },
    alert: message => alerts.push(message),
    openExternalLink: url => opened.push(url),
    onDemandClips: [legacy, scheduled],
    studentOnDemandPublishTimer: undefined,
    setTimeout: (callback, delay) => (timer = { callback, delay }),
    clearTimeout: () => { timer = null; },
    refreshStudentOnDemandFilter: preservePlayback => { assert.equal(preservePlayback, true); refreshes++; },
    parseRecordDate: value => value ? new Date(value) : null,
    activeStudentLearningView: 'onDemand',
    currentStudent: { grade: 'M3' },
    isCurrentStudentSession: () => true,
    isStudentLearningFeatureReady: () => true,
    isStudentLimitedAccess: () => false,
    studentCanAccessOnDemandGrade: () => true,
    courseFeatureEnabled: () => true,
    shouldEnforceStudentMediaAccess: () => true,
    studentCanAccessCourseMedia: () => true,
    courses: entitled,
    getElement: id => elements[id] || null,
    parsePdfFilesFromText: () => [],
    createFirebaseDocId: () => 'created',
    setFirebaseDocument: async (collection, item) => writes.push([collection, { ...item }]),
    openEditBubble: (title, body, save) => { editBody = body; saveEdit = save; },
    closeEditBubble() {},
    bubbleValue: id => elements[id].value,
    bubbleSelectValue: id => elements[id].value,
    subjectOptionsHtml: () => '',
    gradeOptionsHtml: () => '',
    escapeHtml: value => value,
    pdfFilesToText: () => '',
    initializeOnDemandPlaylistAutoName() {},
    renderOnDemandTable() {},
    updateStudentCourseDisplay() {}
  });
  for (const [first, last] of [
    ['function parseOnDemandPublishAt(', 'let adminOnDemandSortDirection'],
    ['function studentHasOnDemandCourseAccess(', 'function renderStudentOnDemandSubjectOptions('],
    ['function getOnDemandClipId(', 'function getStudentActiveOnDemandClip('],
    ['function getOnDemandYouTubeId(', 'function getOnDemandEmbedUrl('],
    ['function getLinkedOnDemandPdfFiles(', 'function openExternalLink('],
    ['function launchOnDemandYouTubePlayer(', 'async function startStudentOnDemandClip('],
    ['function openOnDemandByCourseId(', 'function openStudentOnlineClass('],
    ['function editOnDemand(', 'function deleteOnDemandClip('],
    ['function clearOnDemandForm(', 'function loadOnlineDocTarget(']
  ]) {
    const start = html.indexOf('    ' + first);
    const end = html.indexOf('    ' + last, start + 1);
    assert.ok(start !== -1 && end > start, first);
    vm.runInContext(html.slice(start, end), context);
  }
  return { context, entitled, legacy, scheduled, opened, alerts, writes, elements,
    setNow: value => { now = value; }, timer: () => timer, refreshes: () => refreshes,
    editBody: () => editBody, saveEdit: () => saveEdit() };
}

test('publish time round trips as Bangkok time regardless of host timezone', () => {
  const { context } = setup();
  assert.equal(context.parseOnDemandPublishAt(input('2026-12-20T09:30')), publishAt);
  assert.equal(context.formatOnDemandPublishInput(publishAt), '2026-12-20T09:30');
  assert.equal(context.parseOnDemandPublishAt(input('')), null);
  assert.equal(context.formatOnDemandPublishInput(null), '');
  assert.throws(() => context.parseOnDemandPublishAt({ value: '', validity: { badInput: true } }));
});

test('all student On-demand entry points enforce the same release boundary', () => {
  const h = setup();
  const c = h.context;
  const items = () => Array.from(c.getStudentOnDemandClips(h.entitled, 'M3', 'Science'));
  assert.deepEqual(items(), [h.legacy]);
  c.launchOnDemandYouTubePlayer('new');
  c.openStudentOnDemandDocument('new', 'https://example.com/doc');
  c.openOnDemandByCourseId('course');
  assert.equal(h.alerts.length, 2);
  assert.deepEqual(h.opened, [h.legacy.link]);
  h.setNow(publishAt);
  assert.deepEqual(items(), [h.scheduled, h.legacy]);
  assert.equal(c.getStudentOnDemandClips([], 'M3', 'Science').length, 0);
  c.launchOnDemandYouTubePlayer('new');
  c.openStudentOnDemandDocument('new', 'https://example.com/doc');
  c.openOnDemandByCourseId('course');
  assert.deepEqual(h.opened.slice(1), [h.scheduled.link, 'https://example.com/doc', h.scheduled.link]);
});

test('an open list refreshes at release time without reloading the data', () => {
  const h = setup();
  h.context.scheduleStudentOnDemandRefresh(h.entitled, 'M3');
  assert.equal(h.timer().delay, 1000);
  h.setNow(publishAt);
  h.timer().callback();
  assert.equal(h.refreshes(), 1);
  h.context.scheduleStudentOnDemandRefresh(h.entitled, 'M3');
  assert.equal(h.timer(), null);
});

test('admin save persists the release and can clear it without changing the clip date', async () => {
  const h = setup();
  for (const [id, value] of Object.entries({
    adminOnDemandSubject: 'Science', adminOnDemandGrade: 'M3', adminOnDemandClipName: 'Science M3',
    adminOnDemandTitle: 'Lesson', adminOnDemandLink: 'https://example.com/new',
    adminOnDemandClipDate: '2026-12-19', adminOnDemandPublishAt: '2026-12-20T09:30',
    adminOnDemandPdfFiles: '', editingOnDemandClipId: '', videoSaveResult: ''
  })) h.elements[id] = { ...input(value), dataset: {} };
  await h.context.saveOnDemandSettings();
  assert.equal(h.writes[0][1].publishAt, publishAt);
  assert.equal(h.writes[0][1].clipDate, '2026-12-19');
  assert.equal(h.elements.adminOnDemandPublishAt.value, '');
  for (const [id, value] of Object.entries({
    adminOnDemandSubject: 'Science', adminOnDemandGrade: 'M3', adminOnDemandClipName: 'Science M3',
    adminOnDemandTitle: 'Lesson', adminOnDemandLink: 'https://example.com/new',
    adminOnDemandClipDate: '2026-12-19', editingOnDemandClipId: 'created'
  })) h.elements[id].value = value;
  await h.context.saveOnDemandSettings();
  assert.equal(h.writes[1][1].publishAt, null);
  assert.equal(h.writes[1][1].clipDate, '2026-12-19');
});

test('edit modal shows the saved Thai time and persists a cleared schedule', async () => {
  const h = setup();
  h.context.editOnDemand('new');
  assert.match(h.editBody(), /id="bubbleOnDemandPublishAt" type="datetime-local" value="2026-12-20T09:30"/);
  for (const [id, value] of Object.entries({
    bubbleOnDemandSubject: 'Science', bubbleOnDemandGrade: 'M3', bubbleOnDemandClipName: 'Science M3',
    bubbleOnDemandTitle: 'Lesson', bubbleOnDemandLink: h.scheduled.link,
    bubbleOnDemandClipDate: h.scheduled.clipDate, bubbleOnDemandPublishAt: '',
    bubbleOnDemandPdfFiles: '', videoSaveResult: ''
  })) h.elements[id] = input(value);
  await h.saveEdit();
  assert.equal(h.writes[0][1].publishAt, null);
  assert.equal(h.scheduled.publishAt, null);
  assert.equal(h.scheduled.clipDate, '2026-12-20');
});
