import {expect, it, vi, afterEach} from "vitest";
import {makeScore} from "../public/js/sound-score.js";
afterEach(()=>vi.useRealTimers());

function fixture(load = async()=>true) {
  const ctx={currentTime:0}, ended=vi.fn(), setScene=vi.fn();
  const score=makeScore(ctx,{}, {read:async()=>({ok:false}),ended},()=>({load,setScene}));
  return {score,ctx,ended,setScene};
}
it.each(["results","victory","retirement"])("stops a missing %s cue after one phrase in played time",async cue=>{
  vi.useFakeTimers();
  const {score,ctx,ended,setScene}=fixture();
  score.setScene(cue);
  await score.serial;
  await vi.advanceTimersByTimeAsync(9000);
  expect(ended).not.toHaveBeenCalled();
  ctx.currentTime=9;
  await vi.advanceTimersByTimeAsync(9000);
  expect(ended).toHaveBeenCalledOnce();
  expect(setScene).toHaveBeenLastCalledWith("drive");
  expect(score.setScene(cue)).toBe(false);
});
it("does not start a delayed grid synth after countdown",async()=>{
  let resolve;
  const {score,setScene}=fixture(()=>new Promise(ok=>resolve=ok));
  score.setScene("grid");
  score.setScene("drive");
  resolve(true);
  await new Promise(ok=>setTimeout(ok,0));
  expect(setScene).not.toHaveBeenCalled();
});
it("does not cut the menu when an old post-race timeout expires",async()=>{
  vi.useFakeTimers();
  const {score,ctx,setScene,ended}=fixture();
  score.setScene("results");
  await score.serial;
  await vi.advanceTimersByTimeAsync(10);
  score.setScene("menu");
  await score.serial;
  ctx.currentTime=21;
  await vi.advanceTimersByTimeAsync(21000);
  expect(setScene).toHaveBeenLastCalledWith("menu");
  expect(ended).not.toHaveBeenCalled();
});
it("releases musicOn when both the track and worklet fail",async()=>{
  const {score,ended}=fixture(async()=>false);
  score.setScene("menu");
  await score.serial;
  await new Promise(ok=>setTimeout(ok,0));
  expect(ended).toHaveBeenCalledWith(true);
  expect(score.playing).toBe(false);
});
