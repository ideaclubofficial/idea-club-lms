const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const featureSource = html.slice(html.indexOf('    const STUDENT_FEATURE_VIEWS ='), html.indexOf('    function resetStudentDataSession('));
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { resolve, promise }; }
function setup() {
  const reads = [], renders = [], liveStarts = [], roots = {};
  function element() {
    return { attrs: {}, children: [], innerHTML: '', className: '',
      setAttribute(k,v) { this.attrs[k]=v; }, getAttribute(k) {return this.attrs[k];},
      querySelector(selector) { return this.children.find(x=>'.'+x.className.split(' ')[0]===selector)||null; },
      querySelectorAll() { return []; },
      prepend(child) {child.parent=this;this.children.unshift(child);},
      remove() {this.parent.children=this.parent.children.filter(x=>x!==this);} };
  }
  for(const id of ['studentDashboard','student-learning','studentOnlineRoomPane','studentOnlineDocsPane','studentOnDemandPane','student-monthly-test','studentAssessmentLoad','studentGamificationPanel','studentMobileGamificationPanel'])roots[id]=element();
  const c = {
    firebaseUser:{uid:'A'},firebaseUserProfile:{},studentDataSessionUid:'A',studentDataSessionVersion:1,studentDataLoadedForUid:'A',
    currentStudent:{id:'A',grade:'ม.1'},courses:[],onlineExamCoursesLoadSeq:0,onlineExamCoursesLoaded:false,onlineExamCourseCache:[],prizeWheelSettings:{},
    studentRealtimeSession:{uid:'A',active:true,studentDocIds:['A'],paymentStudentIds:['A'],groups:{}},
    isCurrentStudentSession:()=>true, getElement:id=>roots[id]||null,
    normalizeOnlineLocation:value=>String(value||'').trim(),isStudentLimitedAccess:()=>false,
    studentHasOnDemandCourseAccess:()=>true,getStudentHistoricalMediaEnrollments:()=>[],markFirestoreQuotaExceeded(){},stopStudentOnDemandPlayback() {},
    document:{createElement:element},console:{warn(){}},safeRun:fn=>fn(),
    ensureStudentDataLoaded:async()=>c.currentStudent,
    getFirebaseCollectionQuiet:async(name,deleted,status)=>{reads.push(name);return [{id:name}];},
    replaceArray:(a,b)=>a.splice(0,a.length,...b),
    getCurrentStudentCourse:()=>({id:'course'}),getSelectedStudentCourseEnrollment:()=>({courseStatus:'อนุมัติแล้ว'}),
    isStudentWithdrawn:()=>false,isCourseStatusApproved:status=>status==='อนุมัติแล้ว',courseFeatureEnabled:()=>true,getStudentMediaEntitledCourses:()=>[],studentCanUseCourseEntitlements:()=>true,getProfileGrade:()=>'',
    startStudentPaymentListeners:(ids,uid,paymentIds,names)=>{
      liveStarts.push(...names); for(const name of names)c.studentRealtimeSession.groups[name]={ready:Promise.resolve(true),failed:false};
    },
    waitForRealtimeCollection:async(live,name,status)=>{if(!await live.groups[name].ready)status.failed=true;},
    studentCalSelectedDate:'', studentReceiptCurrentPage:1, prizeWheelSpinning:false, pwSpinRunId:0, pwLastSpinResult:null, pwLastWinner:null, pwHCurrentX:0, pwResultClearTimer:null, avatarBattleState:null, wardrobePreviewId:'',
  };
  const queries = [];
  function query(name) {
    const spec = { name, filters: [] };
    return {
      where(field, operator, value) { spec.filters.push([field, operator, value]); return this; },
      orderBy() { return this; },
      limit(value) { spec.limit = value; return this; },
      async get() { reads.push(name); queries.push(spec); return { docs: [{ id:name, data:()=>({id:name}) }] }; }
    };
  }
  c.db={collection:query};
  for(const name of ['payments','paymentMonths','receipts','paymentBundles','onDemandClips','onlineRooms','onlineDocuments','monthlyExamLinks','scoreReports','adminScoreRecords','leaderboardProfiles','gamificationRewards','specialVoucherActivities','prizeWheelItems','prizeWheelSpins','avatarBattleQuestions','gamificationRedemptions','studentGamificationProfiles','studentGamificationEvents','studentPersonalQuests'])c[name]=[];
  for(const name of ['renderStudentOnlineClasses','renderStudentOnDemandClasses','renderStudentMobileLearning','renderStudentMobileOnlineClasses','renderStudentMobileOnDemandClasses','renderStudentLearningDocuments','renderStudentExamFilters','renderScoreHistoryByMonth','renderStudentMobileExam','renderOnlineExamCourseGrid','updateStudentInWebExamUx','renderStudentGamificationPanel']) c[name]=()=>renders.push(name);
  vm.createContext(c);vm.runInContext(featureSource,c);
  vm.runInContext(html.slice(html.indexOf('    function studentCollectionUsesAuthUidOnly('), html.indexOf('    function createRealtimeCollectionGroup(')), c);
  vm.runInContext(html.slice(html.indexOf('    function resetStudentGameActivity('), html.indexOf('    function renderStudentGamificationPanel(')), c);
  return {c,reads,renders,liveStarts,roots,queries};
}

test('preparing UI leaves media behind explicit menus and each menu reads its own data',async()=>{
  const h=setup();
  h.c.prepareStudentFeatureViews();
  assert.deepEqual(h.reads,[]);
  assert.match(h.roots.studentGamificationPanel.children[0].innerHTML, /โหลดข้อมูล/);
  assert.deepEqual(h.liveStarts, []);
  assert.equal(h.roots.studentOnlineRoomPane.attrs['data-student-feature-state'],'idle');
  await h.c.openStudentLearningView('onlineRoom');
  assert.deepEqual(h.reads,['onlineRooms','courses']);
  assert.equal(h.c.onlineRooms.length,1);
  assert.equal(h.c.onDemandClips.length,0);
  await h.c.openStudentLearningView('onlineDocs');
  assert.deepEqual(h.reads,['onlineRooms','courses','onlineDocuments']);
  await h.c.openStudentLearningView('onDemand');
  await h.c.openStudentLearningView('onlineRoom');
  assert.deepEqual(h.reads,['onlineRooms','courses','onlineDocuments','onDemandClips']);
  assert.equal(h.roots.studentOnlineRoomPane.attrs['data-student-feature-state'],'ready');
});

test('feature waits for home and concurrent requests including force share one load',async()=>{
  const h=setup(),gate=deferred();
  h.c.ensureStudentDataLoaded=()=>gate.promise;
  const tasks=[h.c.ensureStudentFeatureData('onDemand'),h.c.ensureStudentFeatureData('onDemand',true)];
  assert.deepEqual(h.reads,[]);
  assert.equal(h.roots.studentOnDemandPane.attrs['aria-busy'],'true');
  gate.resolve(h.c.currentStudent);
  await Promise.all(tasks);
  await h.c.ensureStudentFeatureData('onDemand');
  assert.equal(h.reads.length,1);
  await h.c.ensureStudentFeatureData('onDemand',true);
  assert.equal(h.reads.length,2);
});

test('failed fetch shows retry state and does not publish incomplete arrays',async()=>{
  const h=setup(), original=h.c.readStudentLearningData;
  h.c.readStudentLearningData=async()=>{throw new Error('offline');};
  await assert.rejects(h.c.ensureStudentFeatureData('onDemand'),/offline/);
  assert.equal(h.roots.studentOnDemandPane.attrs['data-student-feature-state'],'error');
  assert.match(h.roots.studentOnDemandPane.children[0].innerHTML,/ลองใหม่/);
  h.c.readStudentLearningData=original;
  assert.equal(await h.c.ensureStudentFeatureData('onDemand'),true);
  assert.equal(h.c.onDemandClips[0].id,'onDemandClips');
});

test('account change discards old feature result and never renders it',async()=>{
  const h=setup(),gate=deferred(),started=deferred();
  h.c.readStudentLearningData=()=>{started.resolve();return gate.promise;};
  const loading=h.c.ensureStudentFeatureData('onDemand');
  await started.promise;
  h.c.resetStudentFeatureData();
  h.c.studentDataSessionVersion++;
  h.c.firebaseUser={uid:'B'};
  gate.resolve({items:[{id:'old-A'}],legacyCourses:[]});
  assert.equal(await loading,false);
  assert.equal(h.c.onDemandClips.length,0);
  assert.equal(h.renders.length,0);
});

test('on-demand without course entitlement does not read clips and rechecks after entitlement changes',async()=>{
  const h=setup();
  h.c.studentHasOnDemandCourseAccess=()=>false;
  await h.c.openStudentLearningView('onDemand');
  assert.deepEqual(h.reads,[]);
  h.c.studentHasOnDemandCourseAccess=()=>true;
  await h.c.openStudentLearningView('onDemand');
  assert.deepEqual(h.reads,['onDemandClips']);
});

test('games overview loads only owned progress and each section is cached separately', async()=>{
  const h=setup();
  await h.c.ensureStudentFeatureData('games');
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.liveStarts, ['studentGamificationProfiles','studentGamificationEvents','studentPersonalQuests']);

  await h.c.openStudentGameSection('gameLeaderboard');
  await h.c.openStudentGameSection('gameWheel');
  assert.deepEqual(h.reads, ['gamificationLeaderboard','prizeWheelItems','prizeWheelSettings','prizeWheelSpins']);
  await h.c.openStudentGameSection('gameLeaderboard');
  assert.equal(h.reads.filter(x=>x==='gamificationLeaderboard').length,1);
  await h.c.openStudentGameSection('gameLeaderboard',true);
  assert.equal(h.reads.filter(x=>x==='gamificationLeaderboard').length,2);

  await h.c.openStudentGameSection('gameBattle');
  assert.ok(!h.reads.some(name=>['monthlyExamLinks','scoreReports','adminScoreRecords','onlineExamResults'].includes(name)));
  await h.c.ensureStudentFeatureData('exams');
  assert.equal(h.reads.filter(x=>x==='onlineExamCourses').length,2);
  assert.equal(h.reads.filter(x=>x==='monthlyExamLinks').length,1);
  assert.equal(h.c.onlineExamCourseCache.length,1);
});

test('shop and linked wheel prizes share rewards and retain all owned redemptions', async()=>{
  const h=setup(), original=h.c.db.collection;
  h.c.firebaseUserProfile={linkedStudentId:'legacy-A'};
  h.c.getFirebaseCollectionQuiet=async name=>{
    h.reads.push(name);
    return name==='prizeWheelItems' ? [{rewardType:'custom',linkedRewardId:'stamp'}] : [{id:name}];
  };
  h.c.db.collection=name=>{
    const query=original(name);
    if(name!=='gamificationRedemptions') return query;
    let field, value;
    return {
      where(key, operator, id) { field=key; value=id; query.where(key,operator,id); return this; },
      async get(options) {
        assert.equal(options?.source, 'server', 'cached empty results must not hide owned cards');
        await query.get();
        const ids=field==='authUid' ? ['shared'] : value==='legacy-A' ? ['shared', ...Array.from({length:105},(_,i)=>'legacy-'+i)] : [];
        return {docs:ids.map(id=>({id,data:()=>({[field]:value})}))};
      }
    };
  };
  await h.c.ensureStudentFeatureData('games');
  assert.equal(await h.c.openStudentGameSection('gameWheel'),true);
  assert.equal(await h.c.openStudentGameSection('gameShop'),true);
  assert.equal(h.reads.filter(x=>x==='gamificationRewards').length,1);
  assert.deepEqual(h.queries.filter(x=>x.name==='gamificationRedemptions'),[
    {name:'gamificationRedemptions',filters:[['authUid','==','A']]},
    {name:'gamificationRedemptions',filters:[['studentId','==','A']]},
    {name:'gamificationRedemptions',filters:[['studentId','==','legacy-A']]}
  ]);
  assert.equal(h.c.gamificationRedemptions.length,106);
  assert.ok(h.c.gamificationRedemptions.some(row=>row.firebaseDocId==='legacy-104'));
});

test('failed exam dependency leaves the overview and other game sections available', async()=>{
  const h=setup(), original=h.c.db.collection;
  h.c.db.collection=name=>{if(name==='onlineExamCourses')return {where(){return this;},get:async()=>{throw new Error('offline');}};return original(name);};
  await h.c.ensureStudentFeatureData('games');
  assert.equal(await h.c.openStudentGameSection('gameBattle'),false);
  assert.equal(h.c.isStudentFeatureReady('gameBattle'),false);
  assert.equal(h.c.isStudentFeatureReady('games'),true);
  assert.equal(await h.c.openStudentGameSection('gameLeaderboard'),true);
  h.c.db.collection=original;
  assert.equal(await h.c.openStudentGameSection('gameBattle',true),true);
});

test('closing a tab and changing accounts discards outstanding game data', async()=>{
  const h=setup(), gate=deferred(), started=deferred(), original=h.c.db.collection;
  h.c.db.collection=name=>name==='gamificationLeaderboard'
    ? {orderBy(){return this;},limit(){return this;},get(){started.resolve();return gate.promise;}}
    : original(name);
  await h.c.ensureStudentFeatureData('games');
  const run=h.c.openStudentGameSection('gameLeaderboard');
  await started.promise;
  await h.c.openStudentGameSection('gameShop');
  h.c.resetStudentFeatureData();
  h.c.studentDataSessionVersion++;
  h.c.firebaseUser={uid:'B'};
  gate.resolve({docs:[{id:'old-A',data:()=>({name:'A'})}]});
  assert.equal(await run,false);
  assert.equal(h.c.leaderboardProfiles.length,0);
  assert.equal(h.c.gamificationRedemptions.length,0);
});

test('game panels render only the selected section and show retry while withholding its actions', async()=>{
  const h=setup(), gate=deferred();
  vm.runInContext(html.slice(html.indexOf('    function renderStudentGameSections('),html.indexOf('    function resetStudentGameActivity(')), h.c);
  Object.assign(h.c, {
    renderStudentAvatarBattleHtml:()=>'<div>battle controls</div>',
    renderStudentGamificationLeaderboardHtml:()=>'<div>leaderboard results</div>',
    renderStudentPrizeWheelHtml:()=>'<div>wheel controls</div>',
    renderStudentVouchersHtml:()=>'<div>voucher history</div>',
    renderStudentGamificationShopHtml:()=>'<div>reward shop</div>'
  });
  await h.c.ensureStudentFeatureData('games');
  assert.doesNotMatch(h.c.renderStudentGameSections({}), /wheel controls|reward shop|battle controls|leaderboard results/);
  h.c.getFirebaseCollectionQuiet=()=>gate.promise;
  const opening=h.c.openStudentGameSection('gameShop');
  assert.match(h.c.renderStudentGameSections({}), /กำลังโหลดข้อมูล/);
  assert.doesNotMatch(h.c.renderStudentGameSections({}), /reward shop/);
  gate.resolve([]);
  await opening;
  assert.match(h.c.renderStudentGameSections({}), /voucher history.*reward shop/);
  h.c.getFirebaseCollectionQuiet=async()=>{throw new Error('offline');};
  await h.c.openStudentGameSection('gameShop', true);
  assert.match(h.c.renderStudentGameSections({}), /ลองใหม่/);
  assert.doesNotMatch(h.c.renderStudentGameSections({}), /reward shop/);
});

test('reward history display caps cannot trigger the old deletion paths', ()=>{
  assert.doesNotMatch(html, /cleanupOldGamificationRedemptions|cleanupOldPrizeWheelSpins|pw trim spins/);
  assert.match(html, /ดูประวัติเพิ่มเติม.*fulfilled\.length/);
});

test('home loading/error states expose a retry and ready removes the notice',()=>{
  const h=setup();h.c.updateStudentHomeLoadStatus('loading');
  assert.equal(h.roots.studentDashboard.attrs['aria-busy'],'true');
  h.c.updateStudentHomeLoadStatus('error');assert.match(h.roots.studentDashboard.children[0].innerHTML,/ลองใหม่/);
  h.c.updateStudentHomeLoadStatus('ready');assert.equal(h.roots.studentDashboard.children.length,0);
});

// Exercise the real login path: no progress read or reward may use an unloaded profile.
test('daily login waits for the stored balance and aborts after an account change', async()=>{
  const h=setup(), gate=deferred(), timers=[];
  Object.assign(h.c, { DAILY_QUESTS_ENABLED:true, dailyLoginQuestTriggeredThisSession:false,
    ensureStudentGamificationData:()=>gate.promise,
    getDailyQuestProgressForStudent:()=>{throw new Error('read before profile ready');},
    setTimeout:fn=>timers.push(fn) });
  const start=html.search(/    (?:async )?function triggerDailyLoginQuestIfNeeded\(/);
  vm.runInContext(html.slice(start,html.indexOf('    // ===========================',start)),h.c);
  const loading=h.c.triggerDailyLoginQuestIfNeeded();
  assert.equal(timers.length,0);
  h.c.firebaseUser={uid:'B'};h.c.studentDataSessionVersion++;
  gate.resolve(true);await loading;
  assert.equal(timers.length,0);
});

test('games wait for owned snapshots before rendering and expose retry on failure', async()=>{
  const h=setup(),gate=deferred();
  h.c.startStudentPaymentListeners=(ids,uid,paymentIds,names)=>{
    h.liveStarts.push(...names);
    for(const name of names)h.c.studentRealtimeSession.groups[name]={ready:gate.promise,failed:false};
  };
  const loading=h.c.ensureStudentFeatureData('games');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.c.isStudentFeatureReady('games'),false);
  assert.ok(!h.renders.includes('renderStudentGamificationPanel'));
  gate.resolve(false);await assert.rejects(loading,/โหลดเหรียญ/);
  assert.equal(h.roots.studentGamificationPanel.attrs['data-student-feature-state'],'error');
  for(const group of Object.values(h.c.studentRealtimeSession.groups))group.ready=Promise.resolve(true);
  h.c.startStudentPaymentListeners=()=>{};
  assert.equal(await h.c.ensureStudentFeatureData('games',true),true);
});

test('session reset clears owned balances, events and quests',()=>{
  const h=setup();
  for(const name of ['studentGamificationProfiles','studentGamificationEvents','studentPersonalQuests'])h.c[name].push({authUid:'A',coins:900});
  h.c.resetStudentFeatureData();
  for(const name of ['studentGamificationProfiles','studentGamificationEvents','studentPersonalQuests'])assert.equal(h.c[name].length,0);
});

test('reward waits for the stored balance, retains coins and deduplicates loaded events',async()=>{
  const h=setup(),gate=deferred(),writes=[];
  let stored=null;
  Object.assign(h.c,{
    ensureStudentGamificationData:async()=>{await gate.promise;stored={id:'old-profile',coins:450,exp:80,level:2};return true;},
    prizeWheelSpinning:false,DAILY_QUESTS_ENABLED:false,
    hasStudentGamificationEvent:()=>h.c.studentGamificationEvents.length>0,
    findCurrentStudentGamificationProfile:()=>stored,
    getCurrentStudentGamificationProfile:()=>({...stored}),
    applyProfessionMultiplier:(p,l,t,exp,coins)=>({exp,coins}),
    getStudentGamificationEventId:()=> 'reward-1',getStudentRecordDocId:s=>s.id,
    formatLevelBonusText:()=>'',saveStudentGamificationAward:async(profile,event)=>writes.push({profile:{...profile},event}),
    alert:()=>{},console:{warn(){},error(){}}
  });
  h.c.LEVEL_UP_BONUS_COINS=20;
  for(const name of ['getStudentGamificationLevelMaxExp','applyStudentGamificationReward']) {
    const at=html.indexOf('    function '+name+'(');
    vm.runInContext(html.slice(at,html.indexOf('\n    }',at)+6),h.c);
  }
  const start=html.indexOf('    async function awardStudentGamification(');
  vm.runInContext(html.slice(start,html.indexOf('    function getStudentGamificationSummaryText(',start)),h.c);
  const awarding=h.c.awardStudentGamification('onDemandClip','clip-1',40,2,'clip');
  assert.equal(writes.length,0);gate.resolve();await awarding;
  assert.equal(writes.length,1);assert.equal(writes[0].profile.coins,452);
  assert.equal(writes[0].profile.id,'old-profile');
  assert.equal(await h.c.awardStudentGamification('onDemandClip','clip-1',40,2,'clip'),false);
  assert.equal(writes.length,1);
  h.c.ensureStudentGamificationData=async()=>{throw new Error('offline');};
  assert.equal(await h.c.awardStudentGamification('onDemandClip','clip-2',40,2,'clip'),false);
  assert.equal(writes.length,1);
});

test('document query stays in the selected grade and reads an out-of-grade legacy suppressor by key',async()=>{
  const h=setup(), calls=[];
  const monthDoc={id:'old',grade:'ม.1',location:''};
  const owner={id:'course-old',grade:'ม.3',location:'ศูนย์เก่า',onlineDocs:[monthDoc]};
  h.c.currentStudent.preferredLocation='ศูนย์ A';
  h.c.courses=[owner];
  h.c.getOnlineDocLocation=(doc,course)=>Object.hasOwn(doc,'location')?doc.location:course.location;
  h.c.getOnlineDocGrade=(doc,course)=>doc.grade||course.grade;
  h.c.getLegacyOnlineDocumentSourceKey=(course,doc)=>course.id+':'+doc.id;
  const documents=[
    {id:'all-centers',grade:'ม.1',location:''},
    {id:'suppressed',grade:'ม.2',status:'deleted',suppressLegacy:true,legacySourceKey:'course-old:old'},
    {id:'unrelated',grade:'ม.3'}
  ];
  h.c.db={collection:name=>({where(field,operator,expected){
    calls.push([name,field,operator,Array.isArray(expected)?Array.from(expected):expected]);
    return {async get(options){
      assert.equal(options.source,'server');
      const rows=(name==='onlineDocuments'?documents:[]).filter(row=>operator==='in'?expected.includes(row[field]):row[field]===expected);
      return {docs:rows.map(row=>({id:row.id,data:()=>row}))};
    }};
  }})};
  await h.c.openStudentLearningView('onlineDocs');
  assert.deepEqual(calls,[
    ['onlineDocuments','grade','==','ม.1'],['courses','grade','==','ม.1'],
    ['onlineDocuments','legacySourceKey','in',['course-old:old']]
  ]);
  assert.deepEqual(h.c.onlineDocuments.map(doc=>doc.id),['all-centers','suppressed']);
  assert.equal(h.c.onlineRooms.length,0);
  assert.deepEqual(h.c.courses,[owner]);
});

test('opening On-demand can recover a previously approved archived course absent from the home list',async()=>{
  const h=setup(), calls=[];
  h.c.getStudentHistoricalMediaEnrollments=()=>[{courseId:'approved-old'}];
  h.c.getCourseForEnrollment=record=>h.c.courses.find(course=>course.firebaseDocId===record.courseId);
  h.c.getStudentMediaEntitledCourses=()=>h.c.courses;
  h.c.studentHasOnDemandCourseAccess=courses=>courses.some(course=>course.access==='On-demand');
  h.c.db={collection(name) {
    if(name==='courses') return {doc:id=>({async get(){
      calls.push([name,id]);
      return {exists:true,id,data:()=>({id,grade:'ม.1',access:'On-demand',archived:true})};
    }})};
    return {where:(field,op,grade)=>({async get(){
      calls.push([name,grade]);
      return {docs:[{id:'clip',data:()=>({id:'clip',grade})}]};
    }})};
  }};
  await h.c.openStudentLearningView('onDemand');
  await h.c.openStudentLearningView('onDemand');
  assert.deepEqual(calls,[['courses','approved-old'],['onDemandClips','ม.1']]);
  assert.equal(h.c.onDemandClips[0].id,'clip');
});

test('scores read only published grade records and exams reuse owned attempts without rereading', async()=>{
  const h=setup(), queries=[];
  h.c.db={collection(name) {
    const filters=[];
    const query={where(field,op,value){filters.push([field,op,value]);return query;},async get(){
      queries.push({name,filters});
      const data=name==='onlineExamResults'?{courseId:'old-exam',studentUid:'A'}:{grade:'ม.1'};
      return {docs:[{id:name,data:()=>data}]};
    }};
    return query;
  }};
  h.c.prepareStudentFeatureViews();
  assert.deepEqual(queries, []);
  await h.c.openStudentAssessmentView('scores');
  assert.deepEqual(queries,[{name:'scoreReports',filters:[['grade','==','ม.1'],['status','==','published']]},
    {name:'adminScoreRecords',filters:[['grade','==','ม.1'],['status','==','published']]}]);
  assert.deepEqual(h.reads,[]);
  queries.length=0;
  await h.c.openStudentAssessmentView('exams');
  assert.equal(queries.filter(query=>query.name==='onlineExamCourses').length,2);
  assert.deepEqual(queries.find(query=>query.name==='onlineExamResults').filters,[['studentUid','==','A']]);
  assert.ok(!queries.some(query=>['scoreReports','adminScoreRecords'].includes(query.name)));
  assert.equal(h.c.getCachedStudentExamResults()['old-exam'].length,1);
  h.c.cacheSubmittedStudentExamResult('new-result',{studentUid:'A',courseId:'new-exam'});
  await h.c.openStudentAssessmentView('scores');
  await h.c.openStudentAssessmentView('exams');
  assert.equal(h.c.getCachedStudentExamResults()['new-exam'][0]._docId,'new-result');
  assert.equal(queries.length,3);
  assert.deepEqual(h.reads,['monthlyExamLinks']);
});

test('stale grade responses cannot publish scores into a different grade', async()=>{
  const h=setup(),gate=deferred(),started=deferred();
  h.c.db={collection(){
    return {where(){return this;},get(){started.resolve();return gate.promise;}};
  }};
  const pending=h.c.openStudentAssessmentView('scores');
  await started.promise;
  h.c.currentStudent.grade='ม.2';
  gate.resolve({docs:[{id:'wrong-grade',data:()=>({grade:'ม.1',status:'published'})}]});
  assert.equal(await pending,false);
  assert.equal(h.c.adminScoreRecords.length,0);
  assert.equal(h.c.isStudentFeatureReady('scores'),false);
});

function setupStudentCourseResources(fixtures) {
  const h = setup();
  const queries = [];
  const redraws = [];
  let course = {id:'A-course', firebaseDocId:'legacy-A', name:'วิทย์', grade:'ม.2', location:'พิษณุโลก'};
  let load = async () => {};
  Object.assign(h.c, {
    currentStudent:{id:'student-doc', authUid:'A', memberId:'0001', grade:'ม.1', preferredLocation:'นครสวรรค์'},
    firebaseReady:true, isQuotaOptimizedLoadingEnabled:()=>true, getLocalDateString:()=> '2026-12-25',
    getCurrentStudentCourse:()=>course,
    getSelectedStudentCourseEnrollment:()=>({courseId:course.id, courseName:course.name}),
    normalizeTextValue:value=>String(value||'').trim(),
    normalizeText:value=>String(value||'').trim(),
    compareMonthlySessionsForDisplay:()=>0,
    isMonthlySessionPublishedForLearners:session=>session.status==='confirmed' && !session.deleted,
    getMonthlyPlanCourseName:()=> '',
    isCurrentStudentMatchRecord:record=>record.studentId==='student-doc' || record.authUid==='A' || record.memberId==='0001',
    firebaseSnapshotItems:snapshot=>snapshot.docs.filter(row=>!row.deleted),
    renderStudentMonthlyPlanSummary:()=>redraws.push(course.id),
    renderStudentLineGroupButton:()=>redraws.push(course.id),
    db:{collection(name){
      function query(filters) {
        return {
          where(field,op,value){return query([...filters,{field,op,value}]);},
          async get(options){
            queries.push({name,...filters.at(-1),filters,source:options.source});
            await load(name);
            return {docs:(fixtures[name]||[]).filter(row=>filters.every(({field,op,value})=>{
              if(op==='==')return row[field]===value;
              if(op==='in')return value.includes(row[field]);
              if(op==='array-contains')return (row[field]||[]).includes(value);
              return (row[field]||[]).some(key=>value.includes(key));
            }))};
          }
        };
      }
      return query([]);
    }}
  });
  vm.runInContext(html.slice(html.indexOf('    function getStudentCourseResourceScope('),html.indexOf('    async function loadStudentDataOnly(')),h.c);
  vm.runInContext(html.slice(html.indexOf('    function getStudentScheduleSessionGrade('),html.indexOf('    function getStudentHolidayCalendarContext(')),h.c);
  vm.runInContext(html.slice(html.indexOf('    function getMonthlySessionDate('),html.indexOf('    function getMonthlySessionTimeRange(')),h.c);
  vm.runInContext(html.slice(html.indexOf('    function getStudentLineGroupForCourse('),html.indexOf('    function renderStudentLineGroupButton(')),h.c);
  return {...h,queries,redraws,setCourse(value){course=value;},setLoad(value){load=value;}};
}

test('student schedule scopes every query by month, reuses results and preserves a failed refresh',async()=>{
  const h=setupStudentCourseResources({monthlyPlanSessions:[
    {id:'dec',monthKey:'2026-12',courseId:'A-course'},
    {id:'jan',monthKey:'2027-01',courseId:'A-course'},
    {id:'legacy',sessionDate:'2025-11-20',courseId:'A-course'}
  ]});
  await h.c.requestStudentCourseResource('schedule');
  assert.deepEqual(Array.from(h.c.getStudentCourseResource('schedule').data,r=>r.id),['dec']);
  assert.ok(h.queries.every(q=>q.filters.some(f=>f.field==='monthKey'&&f.value==='2026-12')));
  vm.runInContext("studentScheduleMonth='2027-01'",h.c);
  await h.c.requestStudentCourseResource('schedule');
  assert.deepEqual(Array.from(h.c.getStudentCourseResource('schedule').data,r=>r.id),['jan']);
  const n=h.queries.length;
  vm.runInContext("studentScheduleMonth='2026-12'",h.c);
  await h.c.requestStudentCourseResource('schedule');
  assert.equal(h.queries.length,n);
  h.setLoad(async()=>{throw Error('offline')});
  assert.equal(await h.c.requestStudentCourseResource('schedule',true),false);
  assert.equal(h.c.getStudentCourseResource('schedule').status,'error');
  assert.equal(h.c.getStudentCourseResource('schedule').data[0].id,'dec');
});

test('explicit all-month schedule keeps old date formats and caches separate courses',async()=>{
  const h=setupStudentCourseResources({monthlyPlanSessions:[
    {id:'old-date',courseId:'legacy-A',sessionDate:'2024-03-12',status:'confirmed',center:'พิษณุโลก',courseGrade:'ม.2'},
    {id:'duplicate',courseId:'A-course',courseName:'วิทย์',combinedCourseIds:['A-course'],status:'confirmed'},
    {id:'shared',courseId:'shared-primary',isSharedClass:true,combinedCourseIds:['A-course'],status:'confirmed'},
    {id:'legacy-name',course:'วิทย์',status:'confirmed'},
    {id:'legacy-shared',courseId:'unlisted',isSharedClass:true,combinedGrades:['ม.2'],status:'confirmed'},
    {id:'owned-private',type:'oneOnOne',studentAuthUid:'A',status:'confirmed'},
    {id:'other-private',type:'oneOnOne',studentAuthUid:'B',courseId:'A-course',status:'confirmed'},
    {id:'other-course',courseId:'B-course',name:'คณิต',status:'confirmed'}
  ]});
  vm.runInContext("studentScheduleMonth='all'",h.c);
  assert.equal(h.c.getStudentCourseResource('schedule'),undefined);
  assert.deepEqual(h.queries,[]);
  const both = await Promise.all([h.c.requestStudentCourseResource('schedule'),h.c.requestStudentCourseResource('schedule',true)]);
  assert.deepEqual(both,[true,true]);
  const rows=h.c.getStudentMonthlyPlanSessionsForCalendar(h.c.getCurrentStudentCourse());
  assert.deepEqual(Array.from(rows,s=>s.id).sort(),
    ['duplicate','legacy-name','legacy-shared','old-date','owned-private','shared']);
  assert.equal(h.c.getMonthlySessionMonthKey(rows.find(s=>s.id==='old-date')),'2024-03');
  assert.ok(h.queries.every(query=>query.name==='monthlyPlanSessions' && query.source==='server'));
  assert.equal(h.queries.filter(query=>query.field==='courseId').length,1);
  assert.deepEqual(Array.from(h.queries[0].value),['A-course','legacy-A']);
  const queryCount=h.queries.length;

  const courseA=h.c.getCurrentStudentCourse();
  h.setCourse({id:'B-course', name:'คณิต', grade:'ม.1', location:'นครสวรรค์'});
  assert.equal(h.c.getStudentCourseResource('schedule'),undefined);
  assert.equal(await h.c.requestStudentCourseResource('schedule'),true);
  assert.ok(h.c.getStudentCourseResource('schedule').data.some(row=>row.id==='other-course'));
  assert.ok(!h.c.getStudentCourseResource('schedule').data.some(row=>row.id==='old-date'));
  const bothCourses=h.queries.length;
  h.setCourse(courseA);
  assert.equal(await h.c.requestStudentCourseResource('schedule'),true);
  assert.ok(bothCourses>queryCount);
  assert.equal(h.queries.length,bothCourses);
});

test('LINE reads only the course grade and chooses the matching center before the same-grade fallback',async()=>{
  const h=setupStudentCourseResources({lineGroups:[
    {id:'other-grade',grade:'ม.1',location:'พิษณุโลก',lineUrl:'https://line.me/other'},
    {id:'fallback',grade:'ม.2',location:'นครสวรรค์',lineUrl:'https://line.me/fallback'},
    {id:'disabled',grade:'ม.2',location:'พิษณุโลก',status:'inactive',lineUrl:'https://line.me/disabled'},
    {id:'matching-legacy',grade:'ม.2',location:'พิษณุโลก',lineUrl:'https://line.me/old'}
  ]});
  assert.equal(await h.c.requestStudentCourseResource('line'),true);
  assert.equal(h.c.getStudentLineGroupForCourse().id,'matching-legacy');
  assert.equal(await h.c.requestStudentCourseResource('line'),true);
  assert.deepEqual(h.queries.map(({filters,...q})=>q),[{name:'lineGroups',field:'grade',op:'==',value:'ม.2',source:'server'}]);
  h.setCourse({id:'another',grade:'ม.2',location:'กำแพงเพชร'});
  assert.equal(await h.c.requestStudentCourseResource('line'),true);
  assert.equal(h.c.getStudentLineGroupForCourse().id,'fallback');
  h.c.studentCanUseCourseEntitlements=()=>false;
  assert.equal(await h.c.requestStudentCourseResource('line',true),false);
  assert.equal(h.queries.length,1);
});

test('course-resource retry is scoped and late account results cannot render',async()=>{
  const h=setupStudentCourseResources({lineGroups:[{id:'old',grade:'ม.2',lineUrl:'https://line.me/old'}]});
  h.setLoad(async()=>{throw new Error('offline');});
  assert.equal(await h.c.requestStudentCourseResource('line'),false);
  assert.equal(h.c.getStudentCourseResource('line').status,'error');
  const gate=deferred();
  h.setLoad(()=>gate.promise);
  const read=h.c.requestStudentCourseResource('line');
  const renderCount=h.redraws.length;
  h.c.resetStudentFeatureData();
  h.c.firebaseUser={uid:'B'};
  h.c.studentDataSessionVersion++;
  gate.resolve();
  assert.equal(await read,false);
  assert.equal(h.c.getStudentCourseResource('line'),undefined);
  assert.equal(h.redraws.length,renderCount);
});
