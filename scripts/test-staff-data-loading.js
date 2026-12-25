const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const test=require('node:test');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const staffSource=html.slice(html.indexOf('    const STAFF_DATA_GROUPS ='),html.indexOf('    async function ensureCoreDataLoaded('));
function source(name){const m=new RegExp('^    (?:async )?function '+name+'\\(','m').exec(html);return html.slice(m.index,html.indexOf('\n    }',m.index)+6);}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
function setup(){
 const reads=[],renders=[],attendanceLoads=[],roots={};
 function element(){return {style:{},parentElement:null,hidden:false,attrs:{},children:[],classList:{hidden:false,contains(k){return k==='hidden'&&this.hidden;}},setAttribute(k,v){this.attrs[k]=v;},querySelector(){return this.children[0]||null;},prepend(n){n.parent=this;this.children.unshift(n);},remove(){this.parent.children=[];}};}
 for(const id of ['admin-video','admin-courses','admin-dashboard','admin-settings','teacher-dashboard','teacher-attendance','teacher-students'])roots[id]=element();
 const c={firebaseReady:true,db:{},firebaseUser:{uid:'A'},studentDataSessionVersion:1,coreDataLoaded:false,PRODUCTION_MODE:true,
   firestoreQuotaBlocked:false,isQuotaOptimizedLoadingEnabled:()=>false,
   adminRealtimeSession:null,isCurrentStudentSession:()=>false,startAdminPaymentDataListeners:()=>null,
   courseEndScheduleTimer:null,courseEndScheduleProcessing:false,clearInterval(){},startCourseEndScheduleChecks(){},
   getFirebaseCollection:async(name,deleted,status)=>{reads.push(name);return [{id:name}];},getFirebasePaymentCollection:async()=>{reads.push('payments');return [{id:'bill'}];},
   applyPaymentRepairsSync() {}, safeRun:fn=>fn(),replaceArray:(a,b)=>a.splice(0,a.length,...b),rebuildStudentLookupMap(){},applySystemSettingsToPage(){},cacheStartupSettings(){},systemSettings:{},prizeWheelSettings:{},
   getElement:id=>roots[id]||null,document:{createElement:element},console:{warn(){},error(){}},
   getPickupDateValue:()=> '2026-11-09',isAttendanceRosterReadyForDate:()=>true,
   loadAttendanceRosterForDate:async date=>{attendanceLoads.push(date);},
   canOpenAdminTab:()=>true,canOpenTeacherTab:()=>true,canOpenTeacherTool:()=>true,
   renderAdminTabContent:id=>renders.push(id),renderTeacherTabContent:id=>renders.push(id)
 };
 for(const name of source('getStaffCollectionTargets').match(/return \{([\s\S]*?)\};/)[1].match(/\b\w+\b/g))if(!c[name])c[name]=[];
 vm.createContext(c);vm.runInContext(staffSource,c);vm.runInContext(source('loadCoreDataFromFirebase'),c);
 return {c,reads,renders,attendanceLoads,roots};
}

test('staff core requests only the five base collections and never repairs records',async()=>{
 const h=setup();await h.c.loadCoreDataFromFirebase();
 assert.deepEqual(h.reads.sort(),['courseEnrollments','courses','settings','students','teachers']);assert.equal(h.c.coreDataLoaded,true);
 assert.ok(!source('loadCoreDataFromFirebase').includes('repair'));
});

test('quota optimized staff startup reads settings only and defers tab datasets',async()=>{
 const h=setup();h.c.isQuotaOptimizedLoadingEnabled=()=>true;await h.c.loadCoreDataFromFirebase();
 assert.deepEqual(h.reads,['settings']);
 assert.deepEqual(Array.from(h.c.getStaffTabCollections('admin-dashboard')),['settings']);
 assert.ok(h.c.getStaffTabCollections('admin-students').includes('courses'));
 assert.ok(!h.c.getStaffTabCollections('admin-students').includes('payments'));
  assert.deepEqual(Array.from(h.c.getStaffTabCollections('teacher-attendance')),['settings','attendanceHistory']);
});

test('quota optimized attendance skips generic 50-student page and uses date roster loader',async()=>{
 const h=setup();h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 await h.c.requestStaffTabData('teacher-attendance');
 assert.deepEqual(h.reads,['settings','attendanceHistory']);
 assert.deepEqual(h.attendanceLoads,['2026-11-09']);
 assert.deepEqual(h.renders,['teacher-attendance']);
});

test('attendance shows the roster while history is pending and only becomes ready after history',async()=>{
 const h=setup(),gate=deferred(),started=deferred(),read=h.c.getFirebaseCollection;
 let rosterRenders=0;
 h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 h.c.renderPickupList=()=>{rosterRenders++;};
 h.c.setAttendanceResult=()=>{};
 h.c.getFirebaseCollection=async(name,...args)=>{
   if(name==='attendanceHistory'){started.resolve();return gate.promise;}
   return read(name,...args);
 };
 const pending=h.c.requestStaffTabData('teacher-attendance');
 await started.promise;
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(rosterRenders,1);
 assert.equal(h.roots['teacher-attendance'].attrs['data-staff-data-state'],'loading');
 assert.equal(h.c.isStaffCollectionReady('attendanceHistory'),false);
 gate.resolve([]);
 assert.equal(await pending,true);
 assert.equal(h.roots['teacher-attendance'].attrs['data-staff-data-state'],'ready');
});

test('attendance changes are blocked until both roster and history are ready',()=>{
 const h=setup();let message='';
 h.c.setAttendanceResult=text=>{message=text;};
 vm.runInContext(source('attendanceDataReadyForChanges'),h.c);
 assert.equal(h.c.attendanceDataReadyForChanges(),false);
 assert.match(message,/โหลดไม่ครบ/);
 vm.runInContext("staffCollectionStates.attendanceHistory = { status: 'ready' }",h.c);
 assert.equal(h.c.attendanceDataReadyForChanges(),true);
 h.c.isAttendanceRosterReadyForDate=()=>false;
 assert.equal(h.c.attendanceDataReadyForChanges(),false);
});

test('teacher home loads schedules but not finance, scores, clips, games or expenses',async()=>{
 const h=setup();await h.c.requestStaffTabData('teacher-dashboard');
 assert.ok(h.reads.includes('monthlyPlanSessions'));assert.ok(h.reads.includes('attendanceHistory'));
 for(const name of ['payments','adminScoreRecords','onDemandClips','gamificationRewards','expenses'])assert.ok(!h.reads.includes(name),name);
 assert.deepEqual(h.renders,['teacher-dashboard']);
});

test('concurrent menus share base collection reads and revisit uses cache',async()=>{
 const h=setup();await Promise.all([h.c.requestStaffTabData('admin-video'),h.c.requestStaffTabData('admin-courses')]);
 for(const name of ['students','teachers','courses','courseEnrollments','settings'])assert.equal(h.reads.filter(x=>x===name).length,1,name);
 const count=h.reads.length;await h.c.requestStaffTabData('admin-video');assert.equal(h.reads.length,count);
});

test('late tab load cannot reopen a tab that the user left',async()=>{
 const h=setup(),gate=deferred(),started=deferred(),read=h.c.getFirebaseCollection;
 h.c.getFirebaseCollection=(name,...args)=>{if(name==='onDemandClips'){started.resolve();return gate.promise;}return read(name,...args);};
 const old=h.c.requestStaffTabData('admin-video');await started.promise;
 h.roots['admin-video'].classList.hidden=true;await h.c.requestStaffTabData('admin-courses');
 gate.resolve([{id:'clip'}]);await old;assert.deepEqual(h.renders,['admin-courses']);
});

test('failed required collection keeps content unavailable and retry fetches only failed data',async()=>{
 const h=setup(),read=h.c.getFirebaseCollection;
 h.c.getFirebaseCollection=async(name,deleted,status)=>{if(name==='onDemandClips'){status.failed=true;return [];}return read(name,deleted,status);};
 assert.equal(await h.c.requestStaffTabData('admin-video'),false);
 assert.equal(h.roots['admin-video'].attrs['data-staff-data-state'],'error');assert.equal(h.renders.length,0);
 h.c.getFirebaseCollection=read;await h.c.requestStaffTabData('admin-video');
 assert.equal(h.reads.filter(n=>n==='students').length,1);assert.deepEqual(h.renders,['admin-video']);
});

test('logout and re-login rejects old dataset and cannot clear newer pending work',async()=>{
 const h=setup(),gate=deferred(),started=deferred();
 h.c.getFirebaseCollection=async(name)=>{if(name==='onDemandClips'){started.resolve();return gate.promise;}return [];};
 const old=h.c.requestStaffTabData('admin-video');await started.promise;
 h.c.resetStaffDataSession();h.c.studentDataSessionVersion++;h.c.firebaseUser={uid:'B'};
 gate.resolve([{id:'old-user'}]);await old;
 assert.equal(h.c.onDemandClips.length,0);assert.equal(h.renders.length,0);
});

test('unauthorized menu and student session never trigger staff queries',async()=>{
 const h=setup();h.c.canOpenAdminTab=()=>false;h.c.canOpenTeacherTool=()=>false;
 assert.equal(await h.c.requestStaffTabData('admin-video'),false);assert.equal(h.reads.length,0);
 h.c.isCurrentStudentSession=()=>true;await assert.rejects(h.c.ensureStaffCollections(['students']));assert.equal(h.reads.length,0);
});

test('embedded teacher tool obeys visible parent and financial summary declares all inputs',()=>{
 const h=setup();const root=h.roots['admin-video'];root.parentElement={classList:{contains:()=>true},style:{},parentElement:null};
 assert.equal(h.c.isStaffTabVisible('admin-video'),false);root.parentElement=null;assert.equal(h.c.isStaffTabVisible('admin-video'),true);
 const names=h.c.getStaffTabCollections('admin-finance-summary');for(const name of ['payments','receipts','paymentBundles','paymentMonths','expenses'])assert.ok(names.includes(name),name);
});

test('staff export publishes all server collections and never replaces loaded UI data',async()=>{
 const h=setup();let exported,clicks=0;
 h.c.canRunHardWipeData=()=>true;h.c.confirm=()=>true;h.c.staffDataExportInProgress=false;
 h.c.students.push({id:'visible'});
 h.c.db.collection=name=>({async get(options){
  assert.equal(options.source,'server');
  return {docs:[{id:'actual-'+name,data:()=>({firebaseDocId:'legacy',deleted:true})}]};
 }});
 h.c.Blob=function(parts){exported=JSON.parse(parts[0]);};
 h.c.URL={createObjectURL:()=> 'blob:test',revokeObjectURL(){}};
 h.c.document={body:{appendChild(){},removeChild(){}},createElement:()=>({click(){clicks++;}})};
 h.c.setTimeout=fn=>fn();
 vm.runInContext(source('exportAllDataBackup'),h.c);
 await h.c.exportAllDataBackup();
 assert.equal(clicks,1);
 assert.deepEqual(h.c.students,[{id:'visible'}]);
 assert.deepEqual(exported.courseEnrollments,[{firebaseDocId:'actual-courseEnrollments',deleted:true}]);
 for(const name of Object.keys(h.c.getStaffCollectionTargets())) assert.equal(exported[name].length,1,name);
});

test('staff export refuses to download when a later collection read fails',async()=>{
 const h=setup();let downloaded=false,message='';
 h.c.canRunHardWipeData=()=>true;h.c.staffDataExportInProgress=false;
 h.c.markFirestoreQuotaExceeded=()=>{};h.c.alert=text=>message=text;h.c.confirm=()=>true;
 h.c.db.collection=name=>({async get(){
  if(name==='courseEnrollments') throw new Error('offline');
  return {docs:[]};
 }});
 h.c.Blob=function(){downloaded=true;};vm.runInContext(source('exportAllDataBackup'),h.c);
 await h.c.exportAllDataBackup();
 assert.equal(downloaded,false);
 assert.equal(h.c.staffDataExportInProgress,false);
 assert.match(message,/ข้อมูลสำรองไม่ครบ.*courseEnrollments/);
});

test('teacher opens the course catalog without rereading students; explicit full roster still includes legacy students',async()=>{
 const h=setup();h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 const rows={
  students:Array.from({length:50},(_,i)=>({id:'secondary-'+i,memberId:String(i).padStart(3,'0'),grade:'ม.1'})).concat([
   {id:'primary',memberId:'999',grade:'ป.4'}, {id:'legacy-primary',grade:'ป.5'}
  ]),
  courses:Array.from({length:100},(_,i)=>({id:'course-'+i,updatedAt:i})).concat([{id:'primary-course',grade:'ป.4'}])
 };
 h.c.COLLECTION_FETCH_LIMITS={students:{orderField:'memberId',limit:50},courses:{orderField:'updatedAt',limit:100}};
 h.c.rememberFirebaseDocument=()=>{};h.c.markFirestoreQuotaExceeded=()=>{};
 h.c.db={collection:name=>{
  let list=rows[name]||[];
  const q={orderBy(field){list=list.filter(r=>r[field]!==undefined);return q;},limit(n){list=list.slice(0,n);return q;},
   async get(){h.reads.push(name);return {docs:list.map(r=>({id:r.id,data:()=>r}))};}};return q;
 }};
 vm.runInContext(source('getFirebaseCollection'),h.c);
 // Another menu may already have cached a capped page.
 await h.c.ensureStaffCollections(['students','courses']);
 assert.equal(h.c.students.length,50);
 await h.c.requestStaffTabData('teacher-students');
 assert.equal(h.reads.filter(name=>name==='students').length,1);
 await h.c.ensureStaffCollections(['students'],{unboundedCollections:['students']});
 assert.ok(h.c.students.some(s=>s.id==='primary'));
 assert.ok(h.c.students.some(s=>s.id==='legacy-primary'));
 assert.ok(h.c.courses.some(c=>c.id==='primary-course'));
 const count=h.reads.length;
 await h.c.requestStaffTabData('teacher-students');
 assert.equal(h.reads.length,count,'complete roster is cached for the session');
});


test('an explicit full roster upgrades a concurrent capped load',async()=>{
 const h=setup(),gate=deferred(),started=deferred(),calls=[];
 h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 h.c.getFirebaseCollection=async(name,deleted,status,options)=>{
  calls.push({name,unbounded:!!(options&&options.unbounded)});
  if(name==='students'&&!options.unbounded){started.resolve();return gate.promise;}
  return [{id:options&&options.unbounded?'complete':'page'}];
 };
 const page=h.c.ensureStaffCollections(['students']);await started.promise;
 const roster=h.c.ensureStaffCollections(['students'],{unboundedCollections:['students']});
 gate.resolve([{id:'first-page'}]);await Promise.all([page,roster]);
 assert.equal(h.c.students[0].id,'complete');
 assert.deepEqual(calls.filter(c=>c.name==='students').map(c=>c.unbounded),[false,true]);
});

test('cached first page cannot bypass teacher roster loading through tab readiness',async()=>{
 const h=setup();h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 await h.c.ensureStaffCollections(h.c.getStaffTabCollections('teacher-students'));
 assert.equal(h.c.requireStaffTabData('teacher-students'),false);
 await h.c.requestStaffTabData('teacher-students');
 assert.equal(h.c.requireStaffTabData('teacher-students'),true);
});

test('opening payment rounds loads prices and the complete course catalog without a billing roster',async()=>{
 const h=setup();
 h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 const reads=[];
 h.c.getFirebaseCollection=async(name,deleted,status,options)=>{
  reads.push({name,unbounded:!!options?.unbounded});
  return [{id:name}];
 };
 await h.c.requestStaffTabData('admin-payment-round');
 assert.ok(reads.some(read=>read.name==='courses'&&read.unbounded));
 assert.ok(reads.some(read=>read.name==='paymentMonths'));
 assert.ok(!reads.some(read=>['students','courseEnrollments','payments','receipts','paymentBundles'].includes(read.name)));
});

function prepareRoster(h,student) {
 h.roots.teacherRosterCourse={value:'math'};
 h.roots.teacherRosterStatus={};
 Object.assign(h.c,{teacherStudentsCurrentPage:1,renderTeacherStudents(){},getTeacherVisibleCourses:()=>[{id:'math'}],
   readScopedCourseRoster:async()=>({students:[student],enrollments:[]}),isStudentInTeacherCourseList:()=>true,
   mergeStudentEntityRecords:rows=>h.c.students.splice(0,h.c.students.length,...rows),
   isStudentVisibleToTeacher:()=>true,markFirestoreQuotaExceeded(){},alert(){},getStudentRecordDocId:s=>s.id,
   getStudentGamificationProfileId:s=>'gamification-'+s.id});
 vm.runInContext('let teacherRosterState=null;',h.c);
 for(const name of ['loadTeacherRoster','getStudentRedemptionIdentitySet','teacherRosterRewardReady'])vm.runInContext(source(name),h.c);
}

test('teacher roster defers saved profession, EXP, coins and rewards until course selection',async()=>{
 const h=setup();h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 const student={id:'primary-child',authUid:'child-auth',memberId:'0099'};
 const saved={id:'saved-profile',studentId:student.id,authUid:student.authUid,profession:'mage',level:7,exp:321,coins:654};
 h.c.getStudentRecordDocId=s=>s.id;
 h.c.getStudentGamificationProfileId=s=>'gamification-'+s.id;
 h.c.normalizeOwnedAvatarItems=v=>v||[];
 h.c.normalizeEquippedAvatarItems=v=>v||{};
 h.c.DEFAULT_GAMIFICATION_PROFESSION_ID='IDEA Explorer';
 for(const name of ['normalizeStudentGamificationProfile','findStudentGamificationProfile','getStudentGamificationProfile'])vm.runInContext(source(name),h.c);
 prepareRoster(h,student);
 h.c.readFirestoreFieldMatches=async(name,filters)=>{
   h.reads.push(name);
   assert.ok(filters.some(f=>f.field==='authUid'&&f.values.includes('child-auth')));
   return name==='studentGamificationProfiles'?[saved]:[{id:'pending',studentId:student.id}];
 };
 await h.c.requestStaffTabData('teacher-students');
 assert.deepEqual(h.reads.sort(),['courses','settings']);
 await h.c.loadTeacherRoster();
 assert.equal(h.c.teacherRosterRewardReady(student),true);
 assert.equal(h.c.gamificationRedemptions[0].id,'pending');
 await h.c.loadTeacherRoster();
 assert.equal(h.reads.filter(name=>name==='studentGamificationProfiles').length,1);
 const profile=h.c.getStudentGamificationProfile(student);
 assert.equal(profile.profession,'mage');assert.equal(profile.level,7);
 assert.equal(profile.exp,321);assert.equal(profile.coins,654);
 assert.ok(h.reads.includes('gamificationRedemptions'));
 for(const name of ['studentPersonalQuests','studentGamificationEvents','specialVoucherActivities'])assert.ok(!h.reads.includes(name),name);
});

test('missing progress blocks reward actions and cannot publish partial data until a retry succeeds',async()=>{
 const h=setup();h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 const student={id:'child'};
 prepareRoster(h,student);
 await h.c.requestStaffTabData('teacher-students');
 h.c.readFirestoreFieldMatches=async name=>{
  if(name==='studentGamificationProfiles')throw Error('offline');
  return [{id:'partial'}];
 };
 await h.c.loadTeacherRoster();
 assert.equal(h.c.gamificationRedemptions.length,0);
 assert.equal(h.c.teacherRosterRewardReady(student),false);
 let opened=0;
 h.c.canTeacherManageStudentReward=()=>true;
 h.c.openGiveExpBubbleForStudent=()=>opened++;
 h.c.openGiveRewardDirectBubble=()=>opened++;
 for(const name of ['openTeacherGiveExpBubble','openTeacherGiveRewardDirectBubble'])vm.runInContext(source(name),h.c);
 await h.c.openTeacherGiveExpBubble('child');h.c.openTeacherGiveRewardDirectBubble('child');
 assert.equal(opened,0);
 h.c.readFirestoreFieldMatches=async name=>name==='studentGamificationProfiles'?[{studentId:'child',id:'profile'}]:[];
 await h.c.loadTeacherRoster(true);
 h.c.openTeacherGiveRewardDirectBubble('child');
 assert.equal(opened,1);
});

test('attendance switches dates without accepting a late response from the previous date',async()=>{
 const h=setup(),first=deferred(),read=h.c.getFirebaseCollection,dates=[];
 h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 h.c.getFirebaseCollection=async(name,del,status,options)=>{
   if(name!=='attendanceHistory')return read(name,del,status,options);
   dates.push(options.attendanceDate);
   assert.equal(options.source,'server');
   return dates.length===1?first.promise:[{id:'new'}];
 };
 const old=h.c.ensureStaffCollections(['attendanceHistory']);
 h.c.getPickupDateValue=()=> '2026-11-10';
 await h.c.ensureStaffCollections(['attendanceHistory']);
 first.resolve([{id:'old'}]);await old;
 await h.c.ensureStaffCollections(['attendanceHistory']);
 assert.deepEqual(dates,['2026-11-09','2026-11-10']);
 assert.equal(h.c.pickupHistory[0].id,'new');
 h.c.getPickupDateValue=()=> '2026-11-11';
 assert.equal(h.c.isStaffCollectionReady('attendanceHistory'),false);
});

test('teacher loads Quest for the selected student only and reuses the complete legacy-aware cache',async()=>{
 const h=setup(),gate=deferred(),queries=[];
 const student={id:'child',authUid:'child-auth'};
 const oldQuest={id:'old',studentId:'child'};
 const authQuest={id:'auth-only',authUid:'child-auth'};
 h.c.getStudentRecordDocId=s=>s.id;
 h.c.canTeacherManageStudentReward=s=>s===student;
 vm.runInContext(source('personalQuestMatchesStudent'),h.c);
 h.c.studentPersonalQuests.push({id:'unrelated',studentId:'other'});
 h.c.db.collection=name=>({where(field,operator,value){
  return {async get(options){
   queries.push({name,field,operator,value,source:options.source});
   await gate.promise;
   const rows=field==='studentId'?[oldQuest]:[oldQuest,authQuest,{id:'deleted',deleted:true}];
   return {docs:rows.map(row=>({id:row.id,data:()=>row}))};
  }};
 }});
 const reads=[h.c.loadTeacherStudentQuests(student),h.c.loadTeacherStudentQuests(student)];
 assert.equal(await h.c.loadTeacherStudentQuests({id:'unrelated'}),false);
 gate.resolve();
 assert.deepEqual(await Promise.all(reads),[true,true]);
 assert.equal(await h.c.loadTeacherStudentQuests(student),true);
 assert.deepEqual(queries,[
  {name:'studentPersonalQuests',field:'studentId',operator:'==',value:'child',source:'server'},
  {name:'studentPersonalQuests',field:'authUid',operator:'==',value:'child-auth',source:'server'}
 ]);
 assert.deepEqual(h.c.studentPersonalQuests.map(row=>row.id),['unrelated','old','auth-only']);
});

test('teacher Quest cache discards old requests after an account change',async()=>{
 const h=setup(),gate=deferred();
 h.c.getStudentRecordDocId=s=>s.id;
 h.c.canTeacherManageStudentReward=()=>true;
 h.c.db.collection=()=>({where(){return this;},get:()=>gate.promise});
 const read=h.c.loadTeacherStudentQuests({id:'child'});
 h.c.resetStaffDataSession();
 h.c.firebaseUser={uid:'B'};h.c.studentDataSessionVersion++;
 gate.resolve({docs:[{id:'old-A',data:()=>({studentId:'child'})}]});
 assert.equal(await read,false);
 assert.deepEqual(h.c.studentPersonalQuests,[]);
});

test('failed Quest snapshot can be retried without treating the list as empty',async()=>{
 const h=setup(),student={id:'child'};
 let offline=true;
 h.c.getStudentRecordDocId=s=>s.id;
 h.c.canTeacherManageStudentReward=()=>true;
 h.c.markFirestoreQuotaExceeded=()=>{};
 vm.runInContext(source('personalQuestMatchesStudent'),h.c);
 h.c.db.collection=()=>({where(){return this;},async get(){
  if(offline)throw new Error('offline');
  return {docs:[{id:'old',data:()=>({id:'old',studentId:'child'})}]};
 }});
 await assert.rejects(h.c.loadTeacherStudentQuests(student),/offline/);
 offline=false;
 assert.equal(await h.c.loadTeacherStudentQuests(student),true);
 assert.equal(h.c.studentPersonalQuests[0].id,'old');
});

test('Quest completion checks server status and legacy award events before paying from a cold cache',async()=>{
 const h=setup(),filters=[],writes=[],awards=[];
 const student={id:'child'};
 const cached={id:'quest-id',studentId:student.id,status:'pending',rewardExp:50};
 let serverQuest={...cached,status:'completed'};
 let events=[{deleted:true},{}];
 Object.assign(h.c,{
  currentTeacher:{},getStudentRecordDocId:s=>s.id,canTeacherManageStudentReward:()=>true,
  findPersonalQuestById:()=>cached,confirm:()=>true,getActiveTeacherAwardInfo:()=>({}),
  firebase:{firestore:{FieldValue:{serverTimestamp:()=>null}}},
  renderTeacherStudents(){},renderStudentGamificationPanel(){},openGiveExpBubbleForStudent(){},
  awardGamificationForStudent:(...args)=>{awards.push(args);return null;}
 });
 h.c.students.push(student);
 for(const name of ['personalQuestMatchesStudent','hasPersonalQuestAward','completePersonalQuest'])vm.runInContext(source(name),h.c);
 h.c.db.collection=name=>{
  if(name==='studentPersonalQuests')return {doc(id){assert.equal(id,cached.id);return {
   async get(options){assert.equal(options.source,'server');return {exists:true,data:()=>serverQuest};},
   async set(payload){writes.push(payload);}
  };}};
  assert.equal(name,'studentGamificationEvents');
  return {where(field,op,value){filters.push([field,op,value]);return this;},async get(options){
   assert.equal(options.source,'server');return {docs:events.map(row=>({data:()=>row}))};
  }};
 };
 await h.c.completePersonalQuest(cached.id);
 assert.equal(writes.length,0);
 assert.equal(filters.length,0);
 serverQuest={...cached,status:'pending'};
 await h.c.completePersonalQuest(cached.id);
 assert.equal(writes[0].status,'completed');
 assert.deepEqual(filters,[['sourceType','==','personalQuest'],['sourceId','==','quest-id']]);
 assert.equal(awards.length,0);
 cached.status='pending';
 events=[{deleted:true}];
 await h.c.completePersonalQuest(cached.id);
 assert.equal(awards.length,1);
});

test('special voucher activities load after opening an authorized voucher and are reused',async()=>{
 const h=setup(),views=[];
 const student={id:'child'};
 let allowed=false;
 Object.assign(h.c,{
  isQuotaOptimizedLoadingEnabled:()=>true, isSpecialVoucherRedemption:()=>true,
  findStudentForRedemption:()=>student, canUseSpecialVoucherForStudent:()=>allowed,
  getSpecialVoucherDisplayTitle:()=> 'บัตรพิเศษ', getStudentDisplayName:()=> 'นักเรียน',
  renderSpecialVoucherActivityOptionsHtml:()=>'<option>IDEA Camp</option>', onSpecialVoucherUseTypeChange(){},
  escapeHtml:String, editBubbleInstanceId:0, alert(){},
  openViewBubble(){h.c.editBubbleInstanceId++;},
  openEditBubble(title, body){views.push(body);}
 });
 h.roots.editBubbleOverlay={classList:{contains:()=>false}};
 h.c.gamificationRedemptions.push({id:'voucher',status:'pending'});
 for(const name of ['jsArg','loadStaffRewardDialog','useSpecialVoucherRedemption'])vm.runInContext(source(name),h.c);
 await h.c.useSpecialVoucherRedemption('voucher');
 assert.deepEqual(h.reads,[]);
 allowed=true;
 await h.c.useSpecialVoucherRedemption('voucher');
 await h.c.useSpecialVoucherRedemption('voucher');
 assert.deepEqual(h.reads,['specialVoucherActivities']);
 assert.equal(views.length,2);
 assert.match(views[0],/IDEA Camp/);
});

function setupPagedStaffLists(records) {
 const h=setup();
 const elements=new Map();
 let visible='admin-announcements';
 for(const id of ['admin-announcements','admin-activity-log']) {
  elements.set(id+'-order',{value:'recent'});
  elements.set(id+'-load',{textContent:''});
 }
 for(const id of ['announcementsPagination','activityLogsPagination']) elements.set(id,{innerHTML:''});
 h.c.getElement=id=>elements.get(id);
 h.c.isStaffTabVisible=id=>id===visible;
 h.c.LIST_PAGE_SIZE=20;
 h.c.firebase={firestore:{FieldPath:{documentId:()=> '__name__'}}};
 h.c.rememberFirebaseDocumentSnapshot=()=>{};
 h.c.markFirestoreQuotaExceeded=()=>{};
 h.c.hasPermission=()=>true;
 h.c.alert=()=>{};
 h.c.renderAnnouncements=h.c.renderActivityLogs=rows=>{h.rendered=Array.from(rows);};
 h.c.db={collection(name){
  let field, limit, cursor;
  const query={
   orderBy(key,direction){field=key;assert.equal(direction,'desc');return query;},
   limit(size){limit=size;return query;},
   startAfter(doc){cursor=doc.id;return query;},
   async get(options){
    assert.equal(options.source,'server');
    h.reads.push({name,field,limit,cursor});
    if(h.beforeRead) await h.beforeRead();
    const sorted=records.filter(r=>field==='__name__'||Object.hasOwn(r,field)).sort((a,b)=>
     field==='__name__'?b.docId.localeCompare(a.docId):b[field]-a[field]);
    const start=cursor?sorted.findIndex(r=>r.docId===cursor)+1:0;
    return {docs:sorted.slice(start,start+limit).map(row=>({id:row.docId,data:()=>row}))};
   }
  };
  return query;
 }};
 const start=html.indexOf('    const STAFF_PAGED_LISTS =');
 const end=html.indexOf('    async function createMonthlyPaymentRecords()',start);
 const listSource=html.slice(start,end).replace(source('renderActivityLogs'),'').replace(source('getActivityLogDate'),'');
 h.c.getActivityLogDate=row=>row.createdAtText||'';
 vm.runInContext(listSource,h.c);
 h.setVisible=tab=>{visible=tab;};
 h.elements=elements;
 return h;
}

test('staff lists query only when visible, reuse pages, and expose records missing the sort field',async()=>{
 const tab='admin-announcements';
 const h=setupPagedStaffLists(Array.from({length:54},(_,i)=>({
  docId:String(i).padStart(3,'0'),updatedAt:i,title:'ประกาศ '+i,deleted:i===53
 })).concat([{docId:'legacy',id:'stored-id',title:'ประกาศเดิม'}]));
 h.setVisible('');
 await h.c.openStaffPagedList(tab);
 assert.equal(h.reads.length,0);
 h.setVisible(tab);
 const initial=h.c.openStaffPagedList(tab);
 assert.equal(h.c.openStaffPagedList(tab),initial);
 await initial;
 assert.equal(h.rendered.length,20);
 assert.equal(h.rendered[0].firebaseDocId,'052');
 assert.equal(h.reads[1].limit,1);
 await h.c.moveStaffPagedListPage(tab,1);
 assert.equal(h.rendered[0].firebaseDocId,'032');
 const count=h.reads.length;
 await h.c.moveStaffPagedListPage(tab,-1);
 await h.c.openStaffPagedList(tab);
 assert.equal(h.reads.length,count);
 h.elements.get(tab+'-order').value='all';
 await h.c.openStaffPagedList(tab);
 assert.equal(h.rendered[0].firebaseDocId,'legacy');
 assert.equal(h.rendered[0].id,'stored-id');
 assert.equal(h.reads[count].field,'__name__');
 await h.c.openStaffPagedList(tab,true);
 assert.ok(h.reads.length>count+1);
});

test('account change discards a pending list and CSV reads the full legacy history separately',async()=>{
 const tab='admin-activity-log';
 const data=Array.from({length:123},(_,i)=>({
  docId:String(i).padStart(3,'0'),action:'Log '+i,createdAt:i,deleted:i===10
 })).concat([{docId:'old',action:'Old log',createdAtText:'legacy date'}]);
 const h=setupPagedStaffLists(data);
 h.setVisible(tab);
 const request=deferred();
 h.beforeRead=()=>request.promise;
 const pending=h.c.openStaffPagedList(tab);
 await Promise.resolve();
 h.c.studentDataSessionVersion++;
 h.c.firebaseUser={uid:'B'};
 h.c.resetStaffPagedLists();
 request.resolve();
 await pending;
 assert.deepEqual(h.rendered,[]);
 h.beforeRead=null;
 let csv;
 h.c.downloadCsv=(name,rows)=>{csv=rows;};
 await h.c.exportActivityLogsCsv({disabled:false});
 assert.equal(csv.length,124);
 assert.equal(csv[1][2],'Old log');
 assert.deepEqual(h.rendered,[]);
});

test('student search scans bounded grade pages and can continue to a legacy match without an index',async()=>{
 const h=setup();
 const rows=Array.from({length:106},(_,index)=>({id:String(index).padStart(3,'0'),grade:'ม.1'}));
 rows[104].studentId='LEGACY-104';
 const reads=[];
 h.c.adminStudentPerPage=20;
 h.c.firebase={firestore:{FieldPath:{documentId:()=> '__name__'}}};
 h.c.db={collection(name){
  assert.equal(name,'students');
  let limit,cursor;
  const query={
   where(field,op,value){assert.deepEqual([field,op,value],['grade','==','ม.1']);return query;},
   orderBy(field){assert.equal(field,'__name__');return query;},
   limit(size){limit=size;return query;},
   startAfter(doc){cursor=doc.id;return query;},
   async get(options){
    assert.equal(options.source,'server');
    reads.push(limit);
    const start=cursor?rows.findIndex(row=>row.id===cursor)+1:0;
    return {docs:rows.slice(start,start+limit).map(row=>({id:row.id,data:()=>row}))};
   }
  };
  return query;
 }};
 h.c.firebaseSnapshotItems=snapshot=>snapshot.docs.map(doc=>doc.data());
 h.c.loadCourseEnrollmentsForStudentPage=async()=>[];
 const filter={grade:'ม.1',keyword:'legacy-104',courseStatus:'ทั้งหมด',payment:'ทั้งหมด',location:'ทั้งหมด',learningStatus:'ทั้งหมด',overdue:'ทั้งหมด'};
 const helpers=['readAdminStudentBatch','readAdminStudentMatches','getVisibleAdminStudents','adminStudentMatchesCenter','getAdminStudentCenter','normalizeOnlineLocation','tfNormalizeCenterText'];
 vm.runInContext(helpers.map(source).join('\n'),h.c);
 const first=await h.c.readAdminStudentMatches(filter,null,()=>true);
 assert.equal(first.students.length,0);
 assert.equal(first.hasMore,true);
 assert.deepEqual(reads,[20,20,20,20,20]);
 const next=await h.c.readAdminStudentMatches(filter,first.cursor,()=>true);
 assert.equal(next.students[0].id,'104');
 assert.equal(next.hasMore,false);
 const all=await h.c.readAdminStudentMatches(filter,null,()=>true,true);
 assert.equal(all.students[0].id,'104');
});

test('admin roster filters by the student center and loads enrollments only for visible rows',async()=>{
 const h=setup();
 const location='IDEA CLUB ศูนย์ นครสวรรค์';
 const filter={grade:'ทั้งหมด',keyword:'',courseStatus:'ทั้งหมด',payment:'ทั้งหมด',location,learningStatus:'ทั้งหมด',overdue:'ทั้งหมด'};
 const rows=[
  {id:'current',preferredLocation:location},
  {id:'legacy',location:'นครสวรรค์'},
  {id:'legacy-center',preferredLocation:' ',center:'นครสวรรค์'},
  {id:'other-center',preferredLocation:'IDEA CLUB ศูนย์ หนองฉาง',location},
  {id:'course-only',course:'คอร์สที่นครสวรรค์'}
 ];
 const expected=['current','legacy','legacy-center'];
 const requests=[];
 h.c.adminStudentPerPage=20;
 h.c.readAdminStudentBatch=async()=>({docs:rows});
 h.c.firebaseSnapshotItems=snapshot=>snapshot.docs;
 h.c.loadCourseEnrollmentsForStudentPage=async students=>{
  requests.push(Array.from(students,student=>student.id));
  return [];
 };
 const helpers=['readAdminStudentMatches','getVisibleAdminStudents','adminStudentMatchesCenter','getAdminStudentCenter','normalizeOnlineLocation','tfNormalizeCenterText'];
 vm.runInContext(helpers.map(source).join('\n'),h.c);
 const ids=students=>Array.from(students,student=>student.id);
 assert.deepEqual(ids(h.c.getVisibleAdminStudents(rows,filter)),expected);
 assert.deepEqual(ids(h.c.getVisibleAdminStudents(rows,{...filter,location:'ทั้งหมด',keyword:'คอร์สที่นครสวรรค์'})),[]);
 const view=await h.c.readAdminStudentMatches(filter,null,()=>true);
 const exported=await h.c.readAdminStudentMatches(filter,null,()=>true,true);
 assert.deepEqual(ids(view.students),expected);
 assert.deepEqual(ids(exported.students),expected);
 assert.deepEqual(requests,[expected]);
});

test('course catalog upgrades an existing capped list once and keeps legacy courses',async()=>{
 const h=setup();
 h.c.isQuotaOptimizedLoadingEnabled=()=>true;
 h.c.getFirebaseCollection=async(name,deleted,status,options)=>{
  h.reads.push(name);
  if(name!=='courses') return [];
  return options.unbounded ? [{id:'new',updatedAt:100},{id:'old',archived:true}] : [{id:'new',updatedAt:100}];
 };
 await h.c.ensureStaffCollections(['courses']);
 await h.c.requestStaffTabData('admin-courses');
 assert.deepEqual(h.c.courses.map(row=>row.id),['new','old']);
 assert.equal(h.reads.filter(name=>name==='courses').length,2);
 await h.c.requestStaffTabData('admin-courses');
 assert.equal(h.reads.filter(name=>name==='courses').length,2);
});

test('course history check finds embedded legacy history without depending on the visible student page',async()=>{
 const h=setup();
 h.c.normalizeTextValue=value=>String(value).trim().toLowerCase();
 h.c.studentHasCompletedCourseRecord=(student,id)=>student.completedCourseId===id;
 h.c.db={collection(name){
  const query={
   where(field,op,value){assert.deepEqual([field,op,value],['courseId','==','legacy-course']);return query;},
   limit(count){assert.equal(count,1);return query;},
   async get(options){
    assert.equal(options.source,'server');
    h.reads.push(name);
    if(name==='courseEnrollments') return {empty:true,docs:[]};
    return {docs:[{id:'old-student',data:()=>({deleted:true,courseCompletionHistory:[{course:'คอร์สเก่า'}]})}]};
   }
  };
  return query;
 }};
 vm.runInContext(source('readAdminCourseRoster'),h.c);
 const checked=await h.c.readAdminCourseRoster({id:'legacy-course',name:'คอร์สเก่า'},'checkHistory');
 assert.equal(checked.hasHistory,true);
 assert.deepEqual(h.reads,['courseEnrollments','students']);
 assert.equal(h.c.students.length,0);
});

test('course roster queries preserve legacy course names and resolve current enrollment links without a full student scan', async () => {
 const queries=[];
 const direct={id:'direct',courseId:'c1'};
 const linked={id:'linked',memberId:'legacy-member'};
 const enrollment={id:'enr',courseId:'c1',memberId:'legacy-member'};
 const c=vm.createContext({
  db:{collection:name=>({where(field,op,values){const query={name,field,op,values};queries.push(query);return query;}})},
  readReceiptQueryRows:async (requests,isCurrent)=>!isCurrent()?[]:
    requests.some(query=>query.name==='courseEnrollments')?[enrollment]:[direct],
  isCourseEnrollmentCurrent:()=>true,
  enrollmentBelongsToStudent:(item,student)=>item.memberId===student.memberId,
  students:[direct,linked],getStudentEntityKey:student=>student.id,
  async loadStudentDisplayRecords(rows){assert.equal(rows[0],enrollment);}
 });
 for(const name of ['readScopedCourseRoster','buildReceiptInQueries'])vm.runInContext(source(name),c);
 const course={id:'c1',name:'Legacy Name'};
 const result=await c.readScopedCourseRoster([course],()=>true,true);
 assert.deepEqual(Array.from(result.students,row=>row.id),['direct','linked']);
 assert.ok(queries.some(query=>query.field==='course'&&query.values.includes('Legacy Name')));
 assert.ok(queries.every(query=>query.op==='in'&&query.values.length===1 || query.field==='course'&&query.values.length===2));
});
