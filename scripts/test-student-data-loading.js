const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
function section(start, end) { return html.slice(html.indexOf(start), html.indexOf(end)); }
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup() {
  const loads = [], listeners = [];
  const query = { where() { return this; }, orderBy() { return this; }, limit() { return this; }, get: async () => ({ docs: [] }),
    onSnapshot(options, next) { Promise.resolve().then(() => next({ docs: [], docChanges: () => [] })); return () => {}; } };
  const c = {
    STUDENT_HOME_REALTIME_COLLECTIONS: ['courseEnrollments','payments'],
    refreshStudentPaymentMonthSelect() {},
    resetStaffDataSession() {}, resetStudentGameActivity() {}, stopStudentOnDemandPlayback() {}, getElement: () => null, onlineExamCoursesLoadSeq: 0, studentCalSelectedDate: '', studentReceiptCurrentPage: 1, studentReceiptPerPage: 20, safeRun: fn => fn(), triggerDailyLoginQuestIfNeeded() {},
    firebase: {firestore: {FieldPath: {documentId: ()=>'__name__'}}},
    firebaseReady: true, firebaseUser: { uid: 'A' }, db: { collection: () => query },
    systemSettings: { quotaOptimizedLoadingDisabled: true }, markFirestoreQuotaExceeded() {}, rememberFirebaseDocumentSnapshot() {},
    isFirestoreQuotaExceededError: () => false,
    console: { log() {}, warn() {} }, currentStudent: null,
    studentDataLoadedForUid: '', studentDataLoadingPromise: null,
    studentDataLoadingForUid: '', studentDataSessionUid: '', studentDataSessionVersion: 0,
    studentRealtimeSession: null, studentRealtimeRefreshTimer: null,
    window: { setTimeout: () => 1 }, clearTimeout() {},
    buildStudentOwnedQuerySpecs: name => [{ key: name, query: c.db.collection(name) }],
    prizeWheelSettings: {}, onlineExamCourseCache: [], onlineExamCoursesLoaded: false,
    getOwnedStudentRecords: () => { const task = deferred(); loads.push(task); return task.promise; },
    normalizeStudentRecordForSession: x => x, getStudentRecordDocId: x => x.id,
    getStudentIdentityKeys: x => [x.id], replaceArray: (a, b) => a.splice(0, a.length, ...b),
    getFirebaseCollectionQuiet: async () => [],
    startStudentPaymentListeners: (ids, uid) => listeners.push(uid), stopStudentPaymentListeners() {},
    findStudentForUserProfile: (profile, uid) => c.students.find(x => x.authUid === uid) || null
  };
  for (const name of ['students','courses','courseEnrollments','onlineRooms','onlineDocuments','onDemandClips','announcements','scoreReports','adminScoreRecords','paymentMonths','lineGroups','payments','receipts','paymentBundles','monthlyExamLinks','monthlyPlanSessions','studentGamificationProfiles','studentGamificationEvents','studentPersonalQuests','leaderboardProfiles','gamificationRewards','gamificationRedemptions','specialVoucherActivities','prizeWheelItems','prizeWheelSpins','avatarBattleQuestions']) c[name] = [];
  vm.createContext(c);
  for (const [start, end] of [
    ['    function createRealtimeCollectionGroup(', '    function stopAdminPaymentDataListeners('],
    ['    function scheduleStudentRealtimeRefresh(', '    function resetStudentDataSession(']
  ]) vm.runInContext(section(start, end), c);
  const resetStart = html.indexOf('    function resetStudentDataSession(');
  if (resetStart !== -1) vm.runInContext(html.slice(resetStart, html.indexOf('    async function loadStudentDataOnly(', resetStart)), c);
  vm.runInContext(section('    async function loadStudentDataOnly(', '    function refreshStudentPanelAfterDataLoad('), c);
  return { c, loads, get listeners() { return c.studentRealtimeSession && c.studentRealtimeSession.active && c.studentRealtimeSession.uiReady ? [c.studentRealtimeSession.uid] : []; }, load: force => c.ensureStudentDataLoaded({}, { force }), finish: (i, uid = 'A') => loads[i].resolve([{ id: uid, authUid: uid }]) };
}

test('concurrent loads including force share one request; completed data is reused', async () => {
  const h = setup();
  const tasks = [h.load(), h.load(), h.load(true)];
  assert.equal(h.loads.length, 1);
  h.finish(0);
  const results = await Promise.all(tasks);
  assert.ok(results.every(x => x.id === 'A'));
  assert.equal((await h.load()).id, 'A');
  assert.equal(h.loads.length, 1);
  assert.deepEqual(h.listeners, ['A']);
  const refresh = h.load(true);
  assert.equal(h.loads.length, 1, 'forced refresh reuses the restored student record');
  await refresh;
});

test('failed load can retry', async () => {
  const h = setup(), first = h.load();
  h.loads[0].reject(new Error('offline'));
  await assert.rejects(first, /offline/);
  const retry = h.load(); h.finish(1); await retry;
  assert.equal(h.c.studentDataLoadedForUid, 'A');
});

test('old account finishing late cannot replace new account or its pending request', async () => {
  const h = setup(), old = h.load();
  h.c.firebaseUser = { uid: 'B' };
  const fresh = h.load();
  h.finish(0); assert.equal(await old, null);
  const joined = h.load(); assert.equal(h.loads.length, 2);
  h.finish(1, 'B'); await Promise.all([fresh, joined]);
  assert.equal(h.c.currentStudent.id, 'B');
  assert.deepEqual(h.listeners, ['B']);
});

test('logout during collection loading prevents all data and listener writes', async () => {
  const h = setup(), gate = deferred();
  let reached;
  const started = new Promise(r => { reached = r; });
  h.c.getFirebaseCollectionQuiet = () => { reached(); return gate.promise; };
  const old = h.load(); h.finish(0); await started;
  h.c.resetStudentDataSession(''); h.c.firebaseUser = null;
  h.c.currentStudent = null; h.c.students.length = 0;
  gate.resolve([{ id: 'stale' }]);
  assert.equal(await old, null);
  assert.equal(h.c.courses.length, 0);
  assert.equal(h.c.students.length, 0);
  assert.equal(h.c.currentStudent, null);
  assert.deepEqual(h.listeners, []);
});

test('logout and login to the same UID does not revive a previous load', async () => {
  const h = setup(), old = h.load();
  h.c.resetStudentDataSession(''); h.c.firebaseUser = { uid: 'A' };
  const fresh = h.load();
  h.finish(1); await fresh;
  h.finish(0); assert.equal(await old, null);
  assert.deepEqual(h.listeners, ['A']);
});

test('missing student and Firebase not ready do not become cached successes', async () => {
  const h = setup(), first = h.load(); h.loads[0].resolve([]); await first;
  assert.equal(h.c.studentDataLoadedForUid, '');
  h.c.firebaseReady = false; await h.load();
  assert.equal(h.c.studentDataLoadedForUid, '');
  h.c.firebaseReady = true;
  const retry = h.load(); h.finish(1); await retry;
  assert.equal(h.c.studentDataLoadedForUid, 'A');
});

for (const failingCollection of ['courses', 'payments', 'announcements']) {
  test(`partial ${failingCollection} failure is not cached and can retry`, async () => {
    const h = setup();
    let fail = true;
    h.c.COLLECTION_FETCH_LIMITS = {};
    h.c.db.collection = name => {
      const query = { where() { return this; }, orderBy() { return this; }, limit() { return this; },
        get: async () => {
          if (fail && name === failingCollection) throw new Error('offline');
          return { docs: [] };
        }, onSnapshot(options, next, error) {
          Promise.resolve().then(() => {
            if (fail && name === failingCollection) error(new Error('offline'));
            else next({ docs: [], docChanges: () => [] });
          });
          return () => {};
        } };
      return query;
    };
    h.c.buildStudentOwnedQuerySpecs = name => [{ label: name, query: h.c.db.collection(name) }];
    vm.runInContext(section('    async function getFirebaseCollection(', '    async function getFirebasePaymentCollection('), h.c);
    vm.runInContext(section('    async function getFirebaseCollectionQuiet(', '    function getStudentRecordDocId('), h.c);
    vm.runInContext(section('    function createRealtimeCollectionGroup(', '    function stopStudentPaymentListeners('), h.c);
    const first = h.load(); h.finish(0); await first;
    assert.equal(h.c.studentDataLoadedForUid, '');
    fail = false;
    const retry = h.load(); assert.equal(h.loads.length, 1, 'retry reuses the cached owned student record');
    await retry;
    assert.equal(h.c.studentDataLoadedForUid, 'A');
  });
}

test('student initial load defers receipt and bundle listeners', async () => {
  const h = setup();
  h.c.loadStudentOwnCollection = () => { throw new Error('Duplicate owned collection read'); };
  const first = h.load(); h.finish(0); await first;
  assert.deepEqual(Object.keys(h.c.studentRealtimeSession.groups), ['courseEnrollments','payments']);
  assert.equal(h.c.studentDataLoadedForUid, 'A');
});

test('listener failure after initial success invalidates cached load on next request', async () => {
  const h = setup(), first = h.load(); h.finish(0); await first;
  const previous = h.c.studentRealtimeSession;
  const oldGroup = previous.groups.payments;
  oldGroup.failed = true;
  const retry = h.load(); assert.equal(h.loads.length, 1, 'listener retry does not repeat student ownership lookups'); await retry;
  assert.notEqual(h.c.studentRealtimeSession.groups.payments, oldGroup);
  assert.equal(oldGroup.active, false);
  assert.equal(h.c.studentDataLoadedForUid, 'A');
});

test('home load never requests deferred clips, exam bank, reward shop or wheel data', async () => {
  const h=setup(),reads=[];
  h.c.getFirebaseCollectionQuiet=async name=>{reads.push(name);return [];};
  const first=h.load();h.finish(0);await first;
  for(const name of ['onDemandClips','monthlyExamLinks','gamificationRewards','prizeWheelItems','prizeWheelSettings','lineGroups','monthlyPlanSessions'])assert.ok(!reads.includes(name),name);
  assert.ok(reads.includes('courses'),'courses fallback');
  for(const name of ['announcements','paymentMonths'])assert.ok(reads.includes(name),name);
  assert.ok(!reads.includes('scoreReports'),'scoreReports is deferred');
  assert.equal(Object.keys(h.c.studentRealtimeSession.groups).length,2);
});

test('student home starts independent reads while enrollment listeners are still loading', async () => {
  const h = setup(), gate = deferred(), reads = [];
  h.c.waitForRealtimeCollection = () => gate.promise;
  h.c.getFirebaseCollectionQuiet = async name => { reads.push(name); return []; };
  const pending = h.load(); h.finish(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(reads.includes('announcements'));
  assert.ok(reads.includes('paymentMonths'));
  assert.ok(!reads.includes('lineGroups'));
  assert.ok(!reads.includes('monthlyPlanSessions'));
  assert.ok(!reads.includes('courses'));
  gate.resolve();
  await pending;
  assert.ok(reads.includes('courses'));
});

test('opening finance loads bundles and receipts independently and reuses their owned listeners', async () => {
  const h = setup();
  const subscriptions = [];
  const callbacks = {};
  h.c.db.collection = name => ({
    where(){return this;},orderBy(){return this;},limit(){return this;},
    get(){subscriptions.push(name);return new Promise(resolve=>{callbacks[name]={next:resolve};});},
    onSnapshot(options, next, error) {
      subscriptions.push(name);
      callbacks[name] = {next, error};
      if (name === 'courseEnrollments' || name === 'payments') {
        queueMicrotask(() => next({docs:[], docChanges:()=>[]}));
      }
      return () => {};
    }
  });
  Object.assign(h.c,{
    isCurrentStudentSession:()=>true, isStudentWithdrawn:()=>false, isStudentLimitedAccess:()=>false,
    isStudentOnLearningPause:()=>false, getSelectedStudentCourseEnrollment:()=>({courseId:'course'}),
    getCurrentStudentCourse:()=>({id:'course'}), courseFeatureEnabled:()=>true,
    firebaseUserProfile:{}, renderStudentReceipts(){}, renderStudentPaymentBundlePanel(){}, updateStudentSlipUploadControls(){},
    getStudentPaymentMonthOptions:()=>['ธันวาคม 2569'],
    getStudentPaymentForSelectedMonth:()=>({id:'payment'}),
    getPaymentDisplayStatus:p=>p.status||'รอชำระเงิน',
    getPaymentBundleForPayment:()=>h.c.paymentBundles[0]||null
  });
  vm.runInContext(section('    function canStudentUploadSlipForMonth(', '    function updateStudentSlipUploadControls('),h.c);
  const first = h.load();
  h.finish(0);
  await first;
  assert.deepEqual(subscriptions,['courseEnrollments','payments']);
  assert.equal(h.c.canStudentUploadSlipForMonth('ธันวาคม 2569'),false);

  const bundles = h.c.requestStudentFinanceSection('paymentBundles');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(subscriptions,['courseEnrollments','payments','paymentBundles']);
  callbacks.paymentBundles.next({docs:[], docChanges:()=>[], metadata:{fromCache:true}});
  assert.equal(h.c.getStudentFinanceSectionStatus('paymentBundles'),'loading');
  assert.equal(h.c.canStudentUploadSlipForMonth('ธันวาคม 2569'),false);
  const activeBundle={id:'old-bundle',data:()=>({status:'รอชำระเงิน'})};
  callbacks.paymentBundles.next({docs:[activeBundle],docChanges:()=>[],metadata:{fromCache:false}});
  assert.equal(await bundles,true);
  assert.equal(h.c.canStudentUploadSlipForMonth('ธันวาคม 2569'),false);
  h.c.paymentBundles[0].status='ยกเลิก';
  assert.equal(h.c.canStudentUploadSlipForMonth('ธันวาคม 2569'),true);
  h.c.getStudentPaymentForSelectedMonth=()=>({id:'paid-legacy',status:'ชำระแล้ว'});
  assert.equal(h.c.canStudentUploadSlipForMonth('ธันวาคม 2569'),false);

  const history=h.c.requestStudentFinanceSection('receipts');
  const sameRequest=h.c.requestStudentFinanceSection('receipts');
  assert.equal(history,sameRequest);
  await new Promise(resolve=>setImmediate(resolve));
  const oldReceipt={id:'older-receipt',data:()=>({status:'published'})};
  callbacks.receipts.next({docs:[oldReceipt],docChanges:()=>[]});
  assert.equal(await history,true);
  assert.equal(await h.c.requestStudentFinanceSection('receipts'),true);
  assert.equal(h.c.receipts[0].firebaseDocId,'older-receipt');
  assert.deepEqual(subscriptions,['courseEnrollments','payments','paymentBundles','receipts']);

  h.c.resetStudentDataSession('B');
  h.c.firebaseUser={uid:'B'};
  callbacks.receipts.next({docs:[oldReceipt],docChanges:()=>[]});
  assert.equal(h.c.receipts.length,0);
  assert.equal(h.c.paymentBundles.length,0);
});

test('receipt history keeps older pages and uses the linked payment for a legacy receipt without a course ID',()=>{
  const h=setup();
  const roots=Object.fromEntries(['studentReceiptTableBody','studentMobileLatestReceipt','studentReceiptPagination','studentMobileReceiptPagination'].map(id=>[id,{innerHTML:''}]));
  Object.assign(h.c,{
    getElement:id=>roots[id],
    isCurrentStudentSession:()=>true,isStudentWithdrawn:()=>false,isStudentOnLearningPause:()=>true,
    getSelectedStudentCourseEnrollment:()=>({courseId:'course'}),getCurrentStudentCourse:()=>({id:'course'}),
    normalizeReceiptStatus:value=>value,isCurrentStudentMatchRecord:receipt=>receipt.authUid==='A',
    findPaymentByAnyId:id=>id==='owned-payment'?{courseId:'course',authUid:'A'}:null,
    isCurrentStudentCoursePaymentRecord:payment=>payment.courseId==='course',
    getReceiptMonth:()=> 'ธันวาคม 2569',getReceiptDisplayTotal:()=>100,
    formatPrice:value=>value+' บาท',escapeHtml:String,actionCall:(name,id)=>name+"('"+id+"')",
    compareThaiMonthYear:()=>0,studentReceiptPerPage:20
  });
  h.c.currentStudent={id:'student',authUid:'A'};
  const pager={mode:'all',pages:[],pending:null,retry:null};
  h.c.studentRealtimeSession={uid:'A',active:true,groups:{},receiptPager:pager,receiptPagers:new Map([['all',pager]])};
  vm.runInContext(section('    function isReceiptVisibleToCurrentStudent(', '    function syncStudentMobileQrBox('),h.c);
  vm.runInContext(section('    function renderStudentReceiptPagination(', "    let studentSlipData ="),h.c);
  h.c.receipts.push(...Array.from({length:20},(_,i)=>({id:i+1,receiptNo:'Receipt '+(i+1),authUid:'A',courseId:'course',status:'published'})),
    {firebaseDocId:'r-legacy',receiptNo:'Legacy receipt',authUid:'A',paymentId:'owned-payment',status:'published'},
    {id:'other',receiptNo:'Other course',authUid:'A',courseId:'different',status:'published'},
    {id:'draft',receiptNo:'Draft receipt',authUid:'A',courseId:'course',status:'draft'});
  const docs=h.c.receipts.slice();
  h.c.studentRealtimeSession.receiptPager.pages.push(
    {rows:docs.slice(0,20).map(row=>({...row,firebaseDocId:String(row.id)})),hasNext:true},
    {rows:docs.slice(20),hasNext:false}
  );
  h.c.replaceArray(h.c.receipts,h.c.studentRealtimeSession.receiptPager.pages[0].rows);
  pager.mode='created';
  h.c.renderStudentReceipts();
  assert.ok(roots.studentReceiptTableBody.innerHTML.indexOf('Receipt 1</td>') <
    roots.studentReceiptTableBody.innerHTML.indexOf('Receipt 20</td>'));
  pager.mode='all';
  h.c.renderStudentReceipts();
  for(const id of ['studentReceiptTableBody','studentMobileLatestReceipt']) {
    assert.match(roots[id].innerHTML,/Receipt 20/);
    assert.doesNotMatch(roots[id].innerHTML,/Legacy receipt|Other course|Draft receipt/);
  }
  h.c.changeStudentReceiptPage(1);
  for(const id of ['studentReceiptTableBody','studentMobileLatestReceipt']) {
    assert.match(roots[id].innerHTML,/Legacy receipt/);
    assert.match(roots[id].innerHTML,/openReceiptStudent\('r-legacy'\)/);
    assert.doesNotMatch(roots[id].innerHTML,/Other course|Draft receipt/);
  }
});

test('student home scopes payments to applicable, registration, and overdue months and upgrades on finance open', async () => {
  const h = setup();
  const subscriptions = [];
  const roundLookups = [];
  const months = {
    newest:'ธันวาคม 2569', skipped:'มกราคม 2570', overdue:'มีนาคม 2568',
    registered:'สิงหาคม 2569', old:'กุมภาพันธ์ 2567'
  };
  const order=[months.old,months.overdue,months.registered,months.newest,months.skipped];
  const payments=[
    {id:'current',month:months.newest},
    {id:'registration',paymentMonth:months.registered},
    {id:'overdue',billingMonth:months.overdue},
    {id:'legacy',billingMonth:months.old}
  ];
  const rounds=[{month:months.newest},{month:months.skipped,skippedStudents:{A:true}}];
  let historySignal=deferred(), selectedMonth=months.newest;
  let historyCallbacks;
  Object.assign(h.c,{
    isQuotaOptimizedLoadingEnabled:()=>true, isCurrentStudentSession:()=>true,
    isStudentWithdrawn:()=>false,isStudentLimitedAccess:()=>false,getCurrentStudentCourse:()=>null,
    getSelectedStudentCourseEnrollment:()=>({courseId:'course'}),
    firebaseUserProfile:{},
    getStudentSelectedPaymentMonth:()=>selectedMonth,
    getPaymentMonthItem:month=>h.c.paymentMonths.find(round=>round.month===month),
    getStudentPaymentMonthOptions:()=>[months.newest,months.old],
    firebaseSnapshotItems:snapshot=>snapshot.docs.map(doc=>doc.data()),
    getStudentRelevantCourses:async()=>[],
    compareThaiMonthYear:(a,b)=>order.indexOf(a)-order.indexOf(b),
    isPaymentMonthVisibleToStudents:r=>r.visibleToStudents!==false,
    isCourseEnrollmentCurrent:()=>true,
    getFirebaseCollectionQuiet:async name=>name==='paymentMonths'?rounds:[],
    getFirebaseCollection:async(name,deleted,status,options)=>{
      assert.equal(name,'paymentMonths');
      assert.equal(options.unbounded,true);
      return rounds.concat([{month:months.old,visibleToStudents:false}]);
    },
    db:{collection(name){
      const watch=(scope, next, error)=>{
        subscriptions.push({name,scope});
        if(name==='payments'&&!scope) {
          historyCallbacks={next,error};historySignal.resolve();
          return ()=>{};
        }
        const docs=(name==='payments'?payments.filter(p=>scope.values.includes(p[scope.field])):[])
          .map(row=>({id:row.id,data:()=>row}));
        queueMicrotask(()=>next({docs,docChanges:()=>[]}));
        return ()=>{};
      };
      return {
        where(field, op, values){return {
          onSnapshot:(options,next,error)=>watch({field,op,values},next,error),
          get:async()=>{
            assert.equal(name,'paymentMonths');
            assert.equal(field,'month');
            assert.equal(op,'==');
            roundLookups.push(values);
            return {docs:[]}; // Some legacy bills have no separate round document.
          }
        };},
        onSnapshot:(options,next,error)=>watch(null,next,error)
      };
    }}
  });
  const first=h.load();
  h.loads[0].resolve([{id:'A',authUid:'A',registeredCourseMonth:months.registered,overdueMonths:[months.overdue]}]);
  await first;
  assert.deepEqual(Array.from(h.c.payments,p=>p.id),['current','registration','overdue']);
  assert.deepEqual(subscriptions.filter(s=>s.name==='payments').map(s=>s.scope.field),['month','paymentMonth','billingMonth']);
  for(const {scope} of subscriptions.filter(s=>s.name==='payments')){
    assert.equal(scope.op,'in');
    assert.ok(scope.values.includes(months.overdue));
    assert.ok(!scope.values.includes(months.old));
    assert.ok(!scope.values.includes(months.skipped));
  }

  const beforeFinance=subscriptions.length;
  assert.equal(await h.c.requestStudentFinanceSection('paymentBundles'),true);
  assert.deepEqual(subscriptions.slice(beforeFinance).map(s=>s.name),['paymentBundles']);
  assert.deepEqual(Array.from(h.c.payments,p=>p.id),['current','registration','overdue']);
  assert.equal(h.c.getStudentFinanceSectionStatus('paymentHistory'),'idle');

  const beforeHistory=subscriptions.length;
  assert.equal(await h.c.requestStudentFinanceSection('paymentHistory'),true);
  assert.equal(subscriptions.length,beforeHistory);
  assert.deepEqual(roundLookups,[]);
  assert.equal(h.c.getStudentFinanceSectionStatus('paymentHistory'),'ready');
  assert.equal(h.c.payments.some(p=>p.id==='legacy'),false);

  selectedMonth=months.old;
  assert.deepEqual(await Promise.all([h.c.loadStudentPaymentMonth(months.old),h.c.loadStudentPaymentMonth(months.old)]),[true,true]);
  assert.equal(h.c.getStudentPaymentMonthStatus(months.old),'ready');
  assert.deepEqual(subscriptions.slice(beforeHistory).map(s=>s.scope.field),['month','paymentMonth','billingMonth']);
  assert.equal(h.c.payments.filter(p=>p.id==='legacy').length,1);
  assert.equal(await h.c.loadStudentPaymentMonth(months.old),true);
  assert.equal(subscriptions.length,beforeHistory+3);
  assert.deepEqual(roundLookups,[months.old]);

  const open=h.c.requestStudentFinanceSection('allPayments');
  await historySignal.promise;
  historyCallbacks.next({docs:[],metadata:{fromCache:true},docChanges:()=>[]});
  assert.equal(h.c.getStudentFinanceSectionStatus('allPayments'),'loading');
  assert.equal(h.c.payments.some(p=>p.id==='current'),true);
  historyCallbacks.error(new Error('offline'));
  assert.equal(await open,false);
  assert.equal(h.c.getStudentFinanceSectionStatus('allPayments'),'error');
  assert.equal(h.c.getStudentFinanceSectionStatus('paymentBundles'),'ready');
  assert.equal(h.c.studentRealtimeSession.groups.payments.active,true);
  assert.deepEqual(Array.from(h.c.payments,p=>p.id),['current','registration','overdue','legacy']);

  historySignal=deferred();
  const retry=h.c.requestStudentFinanceSection('allPayments');
  await historySignal.promise;
  historyCallbacks.next({docs:payments.map(row=>({id:row.id,data:()=>row})),metadata:{fromCache:false},docChanges:()=>[]});
  assert.equal(await retry,true);
  assert.equal(h.c.getStudentFinanceSectionStatus('paymentHistory'),'ready');
  assert.equal(h.c.studentRealtimeSession.groups.payments.active,false);
  assert.equal(h.c.studentRealtimeSession.groups['paymentMonth:'+months.old].active,false);
  assert.equal(h.c.payments.some(p=>p.id==='legacy'),true);
  assert.equal(h.c.paymentMonths.find(r=>r.month===months.old).visibleToStudents,false);
  const count=subscriptions.length;
  assert.equal(await h.c.requestStudentFinanceSection('allPayments'),true);
  assert.equal(await h.c.requestStudentFinanceSection('paymentHistory'),true);
  assert.equal(await h.c.requestStudentFinanceSection('paymentBundles'),true);
  await h.load();
  assert.equal(subscriptions.length,count);
});

test('summary months are selectable and only confirmed, configured current bills allow slip upload',()=>{
  const h=setup();
  const recent='ธันวาคม 2569', old='พฤศจิกายน 2569', unknown='ตุลาคม 2569';
  const summary={active:true,initialized:true,failed:false,summaryMonths:new Set([recent,unknown])};
  h.c.studentRealtimeSession={uid:'A',active:true,groups:{payments:summary,paymentBundles:{active:true,initialized:true}}};
  h.c.currentStudent={id:'A'};
  Object.assign(h.c,{
    isCurrentStudentSession:()=>true,isStudentLimitedAccess:()=>false,isStudentWithdrawn:()=>false,
    getSelectedStudentCourseEnrollment:()=>({courseId:'course'}),getCurrentStudentCourse:()=>null,
    getVisiblePaymentMonthsForStudents:()=>[{month:recent},{month:old}],
    isStudentBillingMonthActive:()=>true,isPaymentMonthVisibleByName:()=>true,
    getStudentVisiblePayments:()=>[{billingMonth:unknown}],isCurrentStudentCoursePaymentRecord:()=>true,
    compareThaiMonthYear:()=>0,getPaymentMonthItem:month=>[recent,old].includes(month)?{month}:null,
    getStudentPaymentForSelectedMonth:()=>null
  });
  vm.runInContext(section('    function getStudentPaymentMonthOptions(', '    function getStudentSelectedPaymentMonth('),h.c);
  vm.runInContext(section('    function canStudentUploadSlipForMonth(', '    function updateStudentSlipUploadControls('),h.c);
  assert.deepEqual(Array.from(h.c.getStudentPaymentMonthOptions()),[recent,unknown]);
  assert.equal(h.c.canStudentUploadSlipForMonth(recent),true);
  assert.equal(h.c.canStudentUploadSlipForMonth(old),false);
  assert.equal(h.c.canStudentUploadSlipForMonth(unknown),false);
  summary.failed=true;
  assert.equal(h.c.canStudentUploadSlipForMonth(recent),false);
  h.c.studentRealtimeSession.groups.paymentHistory={active:true,initialized:true,failed:false};
  assert.deepEqual(Array.from(h.c.getStudentPaymentMonthOptions()),[recent,old,unknown]);
  assert.equal(h.c.canStudentUploadSlipForMonth(old),true);
});

test('legacy receipts resolve only referenced owned bills, including numeric IDs, and reuse the result', async()=>{
  const h=setup();
  const reads=[];
  const canonical={authUid:'A',courseId:'course',billingMonth:'มกราคม 2568'};
  const legacy={id:73,authUid:'A',courseId:'course',paymentMonth:'ธันวาคม 2567'};
  const denied=Object.assign(new Error('denied'),{code:'permission-denied'});
  const records=[
    {id:'normal',data:()=>({authUid:'A',courseId:'course',status:'published',paymentId:'unnecessary'})},
    {id:'direct',data:()=>({authUid:'A',status:'published',paymentId:'actual-doc'})},
    {id:'legacy',data:()=>({authUid:'A',status:'published',paymentId:'73'})},
    {id:'denied',data:()=>({authUid:'A',status:'published',paymentId:'not-owned'})},
    {id:'again',data:()=>({authUid:'A',status:'published',paymentId:'actual-doc'})}
  ];
  Object.assign(h.c,{
    isCurrentStudentSession:()=>true,isStudentWithdrawn:()=>false,isStudentOnLearningPause:()=>true,
    getSelectedStudentCourseEnrollment:()=>({courseId:'course'}),getCurrentStudentCourse:()=>null,
    findPaymentByAnyId:()=>null,isCurrentStudentMatchRecord:record=>record.authUid==='A',
    normalizeReceiptStatus:status=>status,firebaseUserProfile:{},renderStudentReceipts(){},
    buildStudentOwnedQuerySpecs:(name,ids,uid)=>[{key:name,query:h.c.db.collection(name).where('authUid','==',uid)}]
  });
  h.c.db.collection=name=>({
    doc(id){return {get:async options=>{
      assert.equal(options.source,'server');
      reads.push(['doc',id]);
      if(id==='actual-doc')return {exists:true,id,data:()=>canonical};
      throw denied;
    }};},
    where(field,op,value){
      return {
        orderBy(){return this;},limit(){return this;},
        get:async()=>({docs:records}),
        onSnapshot(options,next){queueMicrotask(()=>next({docs:name==='receipts'?records:[],docChanges:()=>[]}));return ()=>{};},
        where(field2,op2,values){
          if(name==='receipts')return this;
          return {get:async options=>{
          assert.equal(options.source,'server');
          reads.push(['scoped',name,field,op,value,field2,op2,Array.from(values)]);
          return {docs:[{id:'legacy-doc',data:()=>legacy}]};
        }};}
      };
    }
  });
  vm.runInContext(section('    function getStoredReceiptMonth(', '    async function readAdminReceiptMonth('),h.c);
  vm.runInContext(section('    function getReceiptMonth(', '    function getPaymentMonthForReceiptData('),h.c);
  vm.runInContext(section('    function findPaymentForReceipt(', '    function getReceiptPrivateLessonItems('),h.c);
  const first=h.load();h.finish(0);await first;
  assert.equal(await h.c.requestStudentFinanceSection('receipts'),true);
  assert.deepEqual(reads,[
    ['doc','actual-doc'],['doc','73'],['doc','not-owned'],
    ['scoped','payments','authUid','==','A','id','in',['73',73,'not-owned']]
  ]);
  assert.equal(h.c.getReceiptMonth(h.c.receipts[1]),'มกราคม 2568');
  assert.equal(h.c.getReceiptMonth(h.c.receipts[2]),'ธันวาคม 2567');
  assert.equal(h.c.findPaymentForReceipt(h.c.receipts[2]).firebaseDocId,'legacy-doc');
  assert.equal(h.c.findPaymentForReceipt(h.c.receipts[3]),null);
  assert.equal(h.c.payments.length,0);
  assert.equal(h.c.studentRealtimeSession.groups.paymentHistory,undefined);
  assert.equal(await h.c.requestStudentFinanceSection('receipts'),true);
  assert.equal(reads.length,4);
});

test('student receipts order by creation time across pages and keep a separate account-wide legacy view',async()=>{
  const h=setup();
  const requests=[];
  const rows=Array.from({length:42},(_,i)=>({id:'receipt-'+String(42-i).padStart(2,'0'),createdAt:i,status:'published'}))
    .map(row=>({id:row.id,data:()=>({...row,courseId:'course',authUid:'A'})}));
  const old={id:'no-date',data:()=>({authUid:'A',courseId:'course',status:'published'})};
  Object.assign(h.c,{
    isCurrentStudentSession:()=>true,isStudentWithdrawn:()=>false,isStudentOnLearningPause:()=>true,
    getSelectedStudentCourseEnrollment:()=>({courseId:'course'}),getCurrentStudentCourse:()=>null,
    firebaseUserProfile:{},renderStudentReceipts(){}
  });
  const subscriptions={where(){return this;},onSnapshot(options,next){queueMicrotask(()=>next({docs:[],docChanges:()=>[]}));return ()=>{};}};
  h.c.db.collection=name=>{
    if(name!=='receipts')return subscriptions;
    const request={filters:[]};
    return {
      where(field,op,value){request.filters.push([field,op,field==='createdAt'?value.valueOf():value]);return this;},
      orderBy(field,dir){request.order=[field,dir];return this;},
      limit(value){request.limit=value;return this;},
      startAfter(cursor){request.cursor=cursor.id;return this;},
      async get(options){
        request.source=options.source;requests.push(request);
        const documents=request.order[0]==='createdAt' ? rows.slice().reverse() : [old,...rows];
        const offset=request.cursor?documents.findIndex(row=>row.id===request.cursor)+1:0;
        return {docs:documents.slice(offset,offset+request.limit)};
      }
    };
  };
  vm.runInContext(section('    function renderStudentReceiptPagination(', "    let studentSlipData ="),h.c);
  const first=h.load();h.finish(0);await first;
  assert.equal(await h.c.requestStudentFinanceSection('receipts'),true);
  assert.deepEqual(requests,[{filters:[['authUid','==','A'],['createdAt','>=',0]],order:['createdAt','desc'],limit:20,source:'server'}]);
  assert.equal(h.c.receipts.length,20);
  assert.equal(h.c.receipts[19].firebaseDocId,'receipt-20');
  assert.equal(await h.c.changeStudentReceiptPage(1),true);
  assert.equal(requests[1].cursor,'receipt-20');
  assert.equal(h.c.receipts[0].firebaseDocId,'receipt-21');
  assert.equal(await h.c.changeStudentReceiptPage(-1),true);
  assert.equal(await h.c.changeStudentReceiptPage(1),true);
  assert.equal(requests.length,2);
  assert.equal(await h.c.changeStudentReceiptPage(1),true);
  assert.equal(requests[2].cursor,'receipt-40');
  assert.equal(h.c.receipts.length,2);
  assert.equal(await h.c.changeStudentReceiptPage(1),false);
  assert.equal(await h.c.openStudentReceiptView('all'),true);
  assert.equal(h.c.receipts[0].firebaseDocId,'no-date');
  assert.deepEqual(requests[3],{filters:[['authUid','==','A']],order:['__name__','desc'],limit:20,source:'server'});
  assert.equal(await h.c.openStudentReceiptView('created'),true);
  assert.equal(h.c.studentReceiptCurrentPage,3);
  assert.equal(requests.length,4);
  assert.equal(await h.c.refreshStudentReceipts(),true);
  assert.equal(requests.length,5);
  assert.equal(requests[4].cursor,undefined);
  assert.equal(h.c.studentRealtimeSession.receiptPager.pages.length,1);
  assert.equal(h.c.studentReceiptCurrentPage,1);
});

test('student receipt detail and PDF recheck the published status of the selected document',async()=>{
  const h=setup(), alerts=[], shown=[], pdfs=[];
  const receipt={firebaseDocId:'old-doc',id:1,authUid:'A',courseId:'course',status:'published',receiptNo:'R1'};
  let status='published';
  Object.assign(h.c,{
    isCurrentStudentSession:()=>true,isStudentWithdrawn:()=>false,isStudentOnLearningPause:()=>true,
    getSelectedStudentCourseEnrollment:()=>({courseId:'course'}),getCurrentStudentCourse:()=>null,
    isCurrentStudentMatchRecord:r=>r.authUid==='A',normalizeReceiptStatus:value=>value,
    renderStudentReceipts(){},alert:message=>alerts.push(message),openViewBubble:(title,html)=>shown.push(html),
    receiptHtml:row=>row.receiptNo,receiptDocumentHtml:row=>row.receiptNo,downloadHtmlAsPdf:(title,html)=>pdfs.push(html),
    escapeHtml:String,actionCall:(name,id)=>name+"('"+id+"')"
  });
  h.c.currentStudent={authUid:'A'};
  h.c.studentRealtimeSession={uid:'A',active:true,groups:{},receiptPager:{pages:[{rows:[receipt]}]}};
  h.c.receipts.push(receipt);
  h.c.db.collection=name=>({doc(id){return {get:async options=>{
    assert.equal(name,'receipts');assert.equal(id,'old-doc');assert.equal(options.source,'server');
    return {id,exists:true,data:()=>({...receipt,status})};
  }};}});
  vm.runInContext(section('    function isReceiptVisibleToCurrentStudent(', '    function renderStudentReceipts('),h.c);
  vm.runInContext(section('    async function openReceiptStudent(', '    function downloadReceiptImage('),h.c);
  await h.c.openReceiptStudent('old-doc');
  assert.equal(shown.length,1);
  await h.c.downloadStudentReceiptPdf('old-doc');
  assert.deepEqual(pdfs,['R1']);
  status='hidden';
  await h.c.downloadStudentReceiptPdf('old-doc');
  assert.deepEqual(pdfs,['R1']);
  assert.equal(h.c.receipts.length,0);
  assert.equal(h.c.studentRealtimeSession.receiptPager.pages[0].rows.length,0);
  assert.equal(alerts.length,1);
});

test('all receipts remain available while the creation time index is unavailable',async()=>{
  const h=setup();
  const fields=[];
  Object.assign(h.c,{
    isCurrentStudentSession:()=>true,isStudentWithdrawn:()=>false,isStudentOnLearningPause:()=>true,
    getSelectedStudentCourseEnrollment:()=>({courseId:'course'}),getCurrentStudentCourse:()=>null,
    firebaseUserProfile:{},renderStudentReceipts(){}
  });
  h.c.db.collection=name=>{
    const state={};
    return {
      where(){return this;},limit(){return this;},orderBy(field){state.field=field;return this;},
      onSnapshot(options,next){queueMicrotask(()=>next({docs:[],docChanges:()=>[]}));return ()=>{};},
      async get(){
        assert.equal(name,'receipts');
        fields.push(state.field);
        if(state.field==='createdAt')throw Object.assign(new Error('index unavailable'),{code:'failed-precondition'});
        return {docs:[{id:'old-receipt',data:()=>({authUid:'A',courseId:'course',status:'published'})}]};
      }
    };
  };
  const first=h.load();h.finish(0);await first;
  assert.equal(await h.c.requestStudentFinanceSection('receipts'),false);
  assert.equal(h.c.studentRealtimeSession.receiptPager.indexUnavailable,true);
  assert.equal(await h.c.openStudentReceiptView('all'),true);
  assert.equal(h.c.receipts[0].firebaseDocId,'old-receipt');
  assert.deepEqual(fields,['createdAt','__name__']);
});
