import test from "node:test";
import assert from "node:assert/strict";
import { Steerer, isLeadIn, hasDestination, isMonologue, steerNote, wordsOf } from "../src/steer.js";
import { Agent } from "../src/agent.js";

test("settled words: only what two live updates agree on", () => {
  const s = new Steerer();
  assert.deepEqual(s.feed("open you"), []);
  assert.deepEqual(s.feed("open youtube and"), ["open"]);
  assert.deepEqual(s.feed("open youtube and go"), ["open", "youtube", "and"]);
});

test("start checks every ~3 words, or as soon as a destination appears", () => {
  const s = new Steerer();
  assert.equal(s.dueStart(["can", "you"]), true); // first look
  assert.equal(s.dueStart(["can", "you", "open"]), false);
  assert.equal(s.dueStart(["can", "you", "open", "youtube"], true), true); // destination: right away
  assert.equal(s.dueStart(wordsOf("can you open youtube and"), false), false);
  assert.equal(s.dueStart(wordsOf("can you open youtube and go to"), false), true); // 3 more words
});

test("steering: every 3 new words, at once when a word changes, last words on a pause", () => {
  const s = new Steerer();
  s.markSent(wordsOf("open youtube and"));
  assert.equal(s.dueSteer(wordsOf("open youtube and go")), false);
  assert.equal(s.dueSteer(wordsOf("open youtube and go to mrbeast")), true);
  s.markSent(wordsOf("open youtube and go to mrbeast"));
  assert.equal(s.dueSteer(wordsOf("open youtube and go to mr")), false); // older, shorter hypothesis
  assert.equal(s.dueSteer(wordsOf("open youtube and go to markiplier")), true); // re-heard differently
  assert.equal(s.dueSteer(wordsOf("open youtube and go to mrbeast please"), true), true); // pause flush
  assert.equal(s.dueSteer(wordsOf("open youtube and go to mrbeast"), true), false); // nothing new
});

test("lead-ins are held until there is something to do", () => {
  for (const t of ["can you open", "please find me", "I want to", "open up my", "hey coast could you"]) assert.ok(isLeadIn(t), t);
  for (const t of ["can you open youtube", "find me a hotel", "open calculator"]) assert.ok(!isLeadIn(t), t);
});

test("destinations", () => {
  assert.ok(hasDestination("open youtube and"));
  assert.ok(hasDestination("go to amazon.com"));
  assert.ok(hasDestination("open up my obsidian", (n) => n === "obsidian"));
  assert.ok(!hasDestination("can you open the"));
  assert.ok(!hasDestination("find me a"));
});

test("long speech from a video is not a command; long requests still are", () => {
  const yt = "and that's when we realised the whole market had shifted because nobody expected the regulators to move this fast and honestly the numbers tell the story better than I can so let's look at what happened next in March";
  assert.ok(isMonologue(yt));
  assert.ok(!isMonologue(yt, { addressed: true }));
  assert.ok(!isMonologue("so my sister is coming next week and we want to go somewhere nice in Tel Aviv something Italian not too expensive around eight in the evening with outdoor seating if possible find us a table"));
  assert.ok(!isMonologue("open youtube"));
});

test("steering replaces, it doesn't pile up; the final sentence wins", () => {
  const a = new Agent({ client: null, computer: {} });
  a.setSteer(steerNote("open youtube and", false));
  a.setSteer(steerNote("open youtube and go to mrbeast", false));
  a.addInstruction("make it loud");
  const p = a.takePending();
  assert.match(p, /so far: "open youtube and go to mrbeast"/);
  assert.doesNotMatch(p, /so far: "open youtube and"\./);
  assert.match(p, /make it loud/);
  assert.equal(a.takePending(), null);
  a.setSteer(steerNote("open youtube and go to mrbeast's channel", true));
  a.reset(); // a fresh chat must not lose it (the task may start a moment after the words)
  assert.match(a.takePending(), /full request is: "open youtube and go to mrbeast's channel"/);
});

test("a shorter hypothesis that agrees is never sent", () => {
  const s = new Steerer();
  s.markSent(wordsOf("open youtube and go to mrbeast"));
  assert.equal(s.dueSteer(wordsOf("open youtube and go to")), false);
});
