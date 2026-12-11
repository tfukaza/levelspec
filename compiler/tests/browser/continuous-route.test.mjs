import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { summarizePlaybackCadence, summarizeCompositorCadence } from '../../tools/perf/playback-cadence.mjs';
import { captureContinuousGpuRoute, summarizeCleanContinuousRoute, summarizeContinuousGpuRoute, worstCompletionSecond } from '../../tools/perf/continuous-route.mjs';

const expected = ['street','lobby'];
test('rolling completion counts include a stalled opening and handle simultaneous fence notices', () => {
  const run = intervals => ({
    frames:intervals.map((_,i)=>({shot:'street',time:i/60})),
    timing:{completionNoticeIntervalsMs:intervals},
  });
  assert.equal(worstCompletionSecond(run([1100,0,100,100])).fps,0);
  assert.equal(worstCompletionSecond(run([0,0,250,250,250,250])).fps,4);
  assert.equal(worstCompletionSecond(run([10,20])),null);
});
const ordinaryFrames = [
  {shot:'street',time:0,cut:false},
  {shot:'street',time:.01,cut:false},
  {shot:'lobby',time:.005,cut:true},
  {shot:'lobby',time:.018,cut:false},
];
const timing = {frames:ordinaryFrames.length,fps:80};
const clean = {frames:ordinaryFrames,timing:{...timing,completionNoticeIntervalsMs:[10,10,10,10]}};

test('attributes the hard-cut interval to the incoming shot and checks its completion rate', () => {
  const slow = summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10,70,10],clean);
  assert.deepEqual(slow.cuts,[{from:'street',to:'lobby',index:2,completedIntervalMs:70}]);
  assert.equal(slow.shots.street.completedFps,100);
  assert.equal(slow.shots.lobby.completedFps,25);
  assert.equal(slow.shots.lobby.p95Ms,70);
  assert.equal(slow.diagnosticMeetsTiming,false);
  assert.equal(slow.meetsTiming,true);
  const fast = summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10,15,10],clean);
  assert.throws(() => summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing,fixedSamples:true},[10,10,15,10],clean), /diagnostic/);
  assert.equal(fast.meetsTiming,true);
  assert.equal(fast.overBudgetCuts.length,0);
});

test('a diagnostic skip does not change the clean verdict, which still rejects slow or missing shots', () => {
  const skipped = summarizeContinuousGpuRoute(expected,
    {frames:ordinaryFrames.slice(0,2),timing:{frames:2,fps:100}},[10,10],clean);
  assert.deepEqual(skipped.missingShots,['lobby']);
  assert.equal(skipped.diagnosticMeetsTiming,false);
  assert.equal(skipped.meetsTiming,true);
  const underBudget = summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10,10,10],
    {...clean,timing:{...clean.timing,fps:59}});
  assert.equal(underBudget.meetsTiming,false);
  const cleanSkipped = summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10,10,10],
    {frames:ordinaryFrames.slice(0,2),timing:{frames:2,fps:100,completionNoticeIntervalsMs:[10,10]}});
  assert.deepEqual(cleanSkipped.cleanMissingShots,['lobby']);
  assert.equal(cleanSkipped.meetsTiming,false);
});

test('requires every shot to sustain the target in the clean lap', () => {
  const slowClean = {...clean,timing:{...clean.timing,completionNoticeIntervalsMs:[5,5,20,20]}};
  const summary = summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10,10,10],slowClean);
  assert.ok(summary.cleanRouteCompletedFps >= 60);
  assert.equal(summary.cleanShots.lobby.completedFps,50);
  assert.equal(summary.cleanCuts[0].completedIntervalMs,20);
  assert.equal(summary.meetsTiming,false);
  const legacy = summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10,10,10],{...clean,timing});
  assert.equal(legacy.cleanShots,null);
  assert.equal(legacy.meetsTiming,false);
});

test('the clean result reports callback p95 and cut spikes while qualifying sustained FPS', () => {
  const stable = summarizeCleanContinuousRoute(expected,clean);
  assert.equal(stable.meetsTiming,true);
  const spike = summarizeCleanContinuousRoute(expected,{
    ...clean,timing:{...clean.timing,completionNoticeIntervalsMs:[5,5,18,5]},
  });
  assert.ok(spike.cleanShots.lobby.completedFps>60);
  assert.equal(spike.cleanShots.lobby.p95Ms,18);
  assert.equal(spike.meetsTiming,true);
  assert.equal(spike.cleanOverBudgetCuts.length,1);
  assert.throws(() => summarizeCleanContinuousRoute(expected,{...clean,fixedSamples:true}),/diagnostic/);
});

test('rejects incomplete GPU timestamps and inconsistent cut labels', () => {
  assert.throws(()=>summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10],clean),/Missing continuous/);
  assert.throws(()=>summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10,10,10],
    {...clean,timing:{...timing,completionNoticeIntervalsMs:[10,10]}}),/Missing clean/);
  const sparse = [10,10,10,10];
  delete sparse[2];
  assert.throws(()=>summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},sparse,clean),/Missing continuous/);
  const frames = ordinaryFrames.map(frame=>({...frame,cut:false}));
  assert.throws(()=>summarizeContinuousGpuRoute(expected,{frames,timing},[10,10,10,10],clean),/film order/);
});

test('pairs each cut with the same lap’s previous and incoming submission durations', () => {
  const submissionTimeline = {startOffsetsMs:[0,4,12,21],durationsMs:[2,7,8,1]};
  const cleanTiming = {...clean.timing,submissionTimeline};
  const measuredTiming = {...timing,submissionTimeline:{...submissionTimeline,durationsMs:[3,6,7,2]}};
  const result = summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing:measuredTiming},[10,10,15,10],
    {...clean,timing:cleanTiming});
  assert.deepEqual(result.cleanCuts,[{from:'street',to:'lobby',index:2,completedIntervalMs:10,
    submissionStartOffsetMs:12,synchronousSubmissionMs:8,previousSynchronousSubmissionMs:7}]);
  assert.deepEqual(result.cuts,[{from:'street',to:'lobby',index:2,completedIntervalMs:15,
    submissionStartOffsetMs:12,synchronousSubmissionMs:7,previousSynchronousSubmissionMs:6}]);
  assert.throws(()=>summarizeContinuousGpuRoute(expected,{frames:ordinaryFrames,timing},[10,10,15,10],
    {...clean,timing:{...cleanTiming,submissionTimeline:{...submissionTimeline,durationsMs:[2,7,8]}}}),
    /Invalid continuous submission timeline/);
});

test('continuous browser replay adds exactly one hardware endpoint per completed frame', async () => {
  const points = [], buffers = [], submits = [];
  let timestamp = 0n, now = 0;
  const queue = {
    submit(commands) { submits.push(commands.length); for(const command of commands) for(const run of command) run(); },
    onSubmittedWorkDone() { now += 10; return Promise.resolve(); },
  };
  const original = queue.onSubmittedWorkDone;
  const device = {
    queue, features: new Set(['timestamp-query']),
    createQuerySet({count}) {
      const query = { values:new BigUint64Array(count), destroyed:false, destroy() { this.destroyed=true; } };
      points.push(query);
      return query;
    },
    createBuffer({size}) {
      const buffer = { data:new ArrayBuffer(size), destroyed:false, async mapAsync() {}, getMappedRange() { return this.data; },
        destroy() { this.destroyed=true; } };
      buffers.push(buffer);
      return buffer;
    },
    createCommandEncoder() {
      const work = [];
      return {
        beginComputePass({timestampWrites:{querySet,endOfPassWriteIndex}}) {
          return {end() { work.push(()=>{timestamp += 10000000n; querySet.values[endOfPassWriteIndex]=timestamp;}); }};
        },
        resolveQuerySet(query,first,count,destination,offset) {
          work.push(()=>new BigUint64Array(destination.data,offset,count).set(query.values.subarray(first,first+count)));
        },
        copyBufferToBuffer(source,sourceOffset,destination,destinationOffset,size) {
          work.push(()=>new Uint8Array(destination.data,destinationOffset,size).set(new Uint8Array(source.data,sourceOffset,size)));
        },
        finish() { return work; },
      };
    },
  };
  const window = {
    __worldSpecView:{backend:'webgpu',renderer:{backend:{device}}},
    __studioChoreography:{async runRouteThroughput(begin) {
      begin();
      for(const _ of ordinaryFrames) await queue.onSubmittedWorkDone();
      return {report:{routeThroughput:{frames:ordinaryFrames,timing}}};
    }},
  };
  const capture = runInNewContext('('+captureContinuousGpuRoute.toString()+')', {
    window,performance:{now:()=>now},GPUBufferUsage:{QUERY_RESOLVE:1,COPY_SRC:2,MAP_READ:4,COPY_DST:8},GPUMapMode:{READ:1},
  });
  const result = await capture();
  assert.deepEqual(Array.from(result.intervals),[10,10,10,10]);
  assert.deepEqual(Array.from(result.fenceIntervals),[10,10,10,10]);
  assert.equal(submits.length,ordinaryFrames.length+2);
  assert.equal(queue.onSubmittedWorkDone,original);
  assert.ok([...points,...buffers].every(resource=>resource.destroyed));
});


test('ordinary Play cadence rejects late cuts and bursty submissions independently of completed throughput', () => {
  const plan=[{id:'street',duration:.03},{id:'lobby',duration:.03}];
  const playback={startedMs:0,finishedMs:80,frames:[
    {shot:'street',time:0,rafMs:0},{shot:'street',time:.03,rafMs:16.7},
    {shot:'lobby',time:0,rafMs:33.3},{shot:'lobby',time:.03,rafMs:50},
  ].map(frame=>({...frame,width:1920,height:1080,visibility:'visible'}))};
  assert.equal(summarizePlaybackCadence(plan,playback).meetsCadence,true);
  const delayed=structuredClone(playback);
  delayed.frames[2].rafMs=45;
  assert.equal(summarizePlaybackCadence(plan,delayed).meetsCadence,false);
  assert.equal(summarizePlaybackCadence(plan,delayed).lateCuts.length,1);
  delayed.frames=playback.frames.slice(0,2);
  assert.equal(summarizePlaybackCadence(plan,delayed).meetsCadence,false);
  playback.frames[1].height=1016;
  assert.throws(()=>summarizePlaybackCadence(plan,playback),/view changed/);
});


test('filters ordinary Play compositor submissions by the marked page renderer', () => {
  const begin='play-start', end='play-end';
  const submit=(ts,pid)=>({ts,pid,ph:'X',name:'Graphics.Pipeline',
    args:{chrome_graphics_pipeline:{step:'STEP_SUBMIT_COMPOSITOR_FRAME'}}});
  const events=[
    {name:begin,ts:0,pid:9},submit(-100,9),submit(100,9),submit(400,8),submit(16800,9),
    submit(60000,9),{name:end,ts:61000,pid:9},submit(61500,9),
  ];
  const result=summarizeCompositorCadence(events,{begin,end});
  assert.equal(result.submissions,3);
  assert.equal(result.p95Ms,43.2);
  assert.equal(result.lateIntervals,1);
  assert.equal(result.rendererPid,9);
});

test('ordinary Play cadence rejects a long in-shot hitch hidden by p95 and average FPS',()=>{
  const budget=1000/60;
  const plan=Array.from({length:9},(_,index)=>({id:'shot-'+index,duration:4}));
  const frames=[];
  let tick=0;
  for(const [index,{id,duration}] of plan.entries()){
    for(let frame=0;frame<=240;frame++,tick++){
      if(index===0&&frame>=80&&frame<88)continue;
      frames.push({shot:id,time:frame===240?duration:frame/60,rafMs:Math.round(tick*budget*10)/10,
        width:1920,height:1080,visibility:'visible'});
    }
  }
  const result=summarizePlaybackCadence(plan,{frames,startedMs:0,finishedMs:tick*budget});
  assert.ok(result.playbackFps>59.7);
  assert.ok(result.p95Ms<=result.budgetMs);
  assert.equal(result.lateCuts.length,0);
  assert.equal(result.severeHitches.length,1);
  assert.ok(result.worstSecond.fps <= 52);
  assert.equal(result.worstSecond.shot,plan[0].id);
  assert.equal(result.severeHitches[0].shot,plan[0].id);
  assert.equal(result.severeHitches[0].missedRefreshes,8);
  assert.equal(result.meetsCadence,false);
});
