import test from "node:test";
import assert from "node:assert/strict";
import { parseOpenCommand, matchApp, resolveTarget } from "../src/quick.js";

const apps = [
  { Name: "Spotify", AppID: "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" },
  { Name: "Spotify Widget", AppID: "x" },
  { Name: "Google Chrome", AppID: "Chrome" },
  { Name: "Microsoft Edge", AppID: "MSEdge" },
  { Name: "Excel", AppID: "Microsoft.Office.EXCEL.EXE.15" },
  { Name: "Uninstall Zoom", AppID: "u" },
  { Name: "Zoom Workplace", AppID: "zoom" },
  { Name: "File Explorer", AppID: "Microsoft.Windows.Explorer" },
  { Name: "WhatsApp", AppID: "wa" },
];

test("parses open commands", () => {
  assert.deepEqual(parseOpenCommand("Open Spotify."), ["spotify"]);
  assert.deepEqual(parseOpenCommand("Hey Claude, open Spotify."), ["spotify"]);
  assert.deepEqual(parseOpenCommand("hey can you please launch chrome and excel for me"), ["chrome", "excel"]);
  assert.deepEqual(parseOpenCommand("open up the file explorer"), ["file explorer"]);
  assert.deepEqual(parseOpenCommand("go to youtube.com"), ["youtube.com"]);
  assert.deepEqual(parseOpenCommand("Start Zoom app please"), ["zoom"]);
  assert.equal(parseOpenCommand("open spotify and play my liberated jazz playlist on shuffle"), null);
  assert.equal(parseOpenCommand("write an email to my teacher"), null);
});

test("matches apps", () => {
  assert.equal(matchApp("spotify", apps).Name, "Spotify");
  assert.equal(matchApp("chrome", apps).Name, "Google Chrome");
  assert.equal(matchApp("edge", apps).Name, "Microsoft Edge");
  assert.equal(matchApp("zoom", apps).Name, "Zoom Workplace");
  assert.equal(matchApp("blender", apps), null);
});

test("apps first, then known sites, then web addresses", () => {
  assert.equal(resolveTarget("whatsapp", apps).kind, "app");
  assert.deepEqual(resolveTarget("youtube", apps), { kind: "url", label: "youtube", target: "https://www.youtube.com" });
  assert.equal(resolveTarget("notion.com", apps).target, "https://notion.com");
  assert.equal(resolveTarget("blender", apps), null);
});

import { parseLocalCommand } from "../src/quick.js";
test("local media commands", () => {
  assert.equal(parseLocalCommand("Next song.").label, "Next track");
  assert.equal(parseLocalCommand("Pause.").label, "Play/pause");
  assert.equal(parseLocalCommand("hey claude turn the volume up").repeat, 5);
  assert.equal(parseLocalCommand("Stop.").type, "stop");
  assert.equal(parseLocalCommand("play some jazz music"), null);
  assert.equal(parseLocalCommand("we should play football"), null);
});

import { parseCloseCommand } from "../src/quick.js";
test("close commands", () => {
  assert.deepEqual(parseCloseCommand("Close Spotify."), ["spotify"]);
  assert.deepEqual(parseCloseCommand("hey claude can you quit chrome and discord"), ["google chrome", "discord"]);
  assert.equal(parseCloseCommand("close this window"), null);
  assert.equal(parseLocalCommand("Close this tab.").label, "Closed tab");
  assert.equal(parseCloseCommand("close the deal with the client tomorrow morning"), null);
});

import { looseTarget, OPEN_VERBS, CLOSE_VERBS, splitCancel } from "../src/quick.js";
test("loose open / close / cancel", () => {
  assert.deepEqual(looseTarget("Yo, open Spotify for me real quick.", OPEN_VERBS).at(-1), "spotify");
  assert.ok(looseTarget("can you like open up spotify please", OPEN_VERBS).includes("spotify"));
  assert.deepEqual(looseTarget("close it", CLOSE_VERBS), ["it"]);
  assert.equal(looseTarget("I really think we should talk about what happened with the open window yesterday", OPEN_VERBS), null);
  assert.deepEqual(splitCancel("Nvm, close it."), { cancel: true, rest: "close it" });
  assert.deepEqual(splitCancel("never mind"), { cancel: true, rest: "" });
  assert.equal(splitCancel("open spotify").cancel, false);
  for (const said of ["Stop taking a long time for calculating moves. Just keep on going. Nice.", "Don't stop, keep going", "stop being so slow", "I can't wait to see it"])
    assert.equal(splitCancel(said).cancel, false, said);
  for (const said of ["Stop.", "stop playing the game", "Stop! Don't keep going", "stop it, you're taking too long", "stop taking screenshots", "Stop. Stop taking so long."])
    assert.equal(splitCancel(said).cancel, true, said);
});

import { splitSteps, isBrowserWord } from "../src/quick.js";
test("split long requests into steps", () => {
  assert.deepEqual(splitSteps("Open my browser, go to ChatGPT and ask him to make me an essay."), ["Open my browser", "go to ChatGPT", "ask him to make me an essay"]);
  assert.deepEqual(splitSteps("open spotify then play my liked songs"), ["open spotify", "play my liked songs"]);
  assert.deepEqual(splitSteps("write an email to Dana and Tom about the trip"), ["write an email to Dana and Tom about the trip"]);
  assert.ok(isBrowserWord("my browser")); assert.ok(isBrowserWord("the internet")); assert.ok(!isBrowserWord("spotify"));
});

test("tiny instant commands", () => {
  for (const [said, label] of [["Left.", "Left"], ["Down", "Down"], ["press enter", "Enter"], ["Scroll down a bit", "Scroll down"], ["Go back.", "Back"], ["new tab", "New tab"], ["Undo that", "Undo"], ["maximize it", "Maximized"], ["minimize my browser", "Minimized"], ["No, no, uh, full screen the browser", "Maximized"], ["could you minimize this uh browser, not make it smaller, just like hide it", "Minimized"]]) {
    assert.equal(parseLocalCommand(said)?.label, label, said);
  }
  assert.equal(parseLocalCommand("I'm going back home tomorrow"), null);
});

test("restAfter: only the words after the early start", async () => {
  const { restAfter } = await import("../src/quick.js");
  assert.equal(restAfter("Open Spotify and play my liked songs.", "Open Spotify"), "and play my liked songs.");
  assert.equal(restAfter("Hey, could you open up my browser?", "Hey, could you open up my browser"), "");
  assert.equal(restAfter("Write an email to my dad saying I'll be home at seven.", "Write an email to my dad"), "saying I'll be home at seven.");
  assert.equal(restAfter("Open Spotify, and then play jazz", "Open Spotify,"), "and then play jazz");
});

test("open_app takes full web addresses, including searches", () => {
  const t = resolveTarget("https://www.google.com/search?q=mandarin+oriental+tokyo", []);
  assert.equal(t.kind, "url");
  assert.equal(t.target, "https://www.google.com/search?q=mandarin+oriental+tokyo");
  assert.equal(resolveTarget("youtube.com/results?search_query=lofi", []).target, "https://youtube.com/results?search_query=lofi");
  assert.equal(resolveTarget("youtube.com", []).kind, "url");
});

test("voice quit command", async () => {
  const { isQuitCommand } = await import("../src/quick.js");
  for (const t of ["Hey Claude, quit.", "Claude, close yourself", "quit Claude Agent", "Hey Claude quit now", "Close yourself.", "Claude, shut down"]) assert.ok(isQuitCommand(t), t);
  for (const t of ["Close it", "Quit Spotify", "Close the window", "I want to quit my job", "Claude, close Spotify"]) assert.ok(!isQuitCommand(t), t);
});

test("per-app media commands", async () => {
  const { parseLocalCommand } = await import("../src/quick.js");
  assert.equal(parseLocalCommand("Pause my my spot fi song.").type, "appmedia");
  assert.equal(parseLocalCommand("Next song on Spotify").action, "next");
  assert.equal(parseLocalCommand("Play Bohemian Rhapsody on Spotify"), null);
  assert.equal(parseLocalCommand("pause the music").type, "keys");
});

test("quit said casually", async () => {
  const { isQuitCommand } = await import("../src/quick.js");
  assert.ok(isQuitCommand("Um, actually, you can just go ahead and quit, thank you"));
  assert.ok(!isQuitCommand("You can quit Spotify"));
  assert.ok(!isQuitCommand("I think you should quit your job"));
});

test("instant scroll (also misheard), filler quit", async () => {
  const { scrollIntent, isFillerQuit } = await import("../src/quick.js");
  assert.equal(scrollIntent("And skirt a bit more"), "down");
  assert.equal(scrollIntent("Scroll up a bit"), "up");
  assert.equal(scrollIntent("I like that skirt"), null);
  assert.equal(scrollIntent("Scroll the pictures again"), null);
  assert.ok(isFillerQuit("Alright, uh, quit"));
  assert.ok(!isFillerQuit("quit Spotify"));
});

test("steps: filler and 'and also' (Ori 2026-12-26)", () => {
  assert.deepEqual(splitSteps("No, no, no, uh, full screen the browser, and also close the tab"), ["full screen the browser", "close the tab"]);
  assert.deepEqual(splitSteps("And then minimize my browser"), ["minimize my browser"]);
});

test("misheard 'Hey Claude, quit' and closing several tabs (log 2026-12-26)", async () => {
  const { isQuitCommand } = await import("../src/quick.js");
  assert.ok(isQuitCommand("Case Claude quin")); assert.ok(isQuitCommand("He's hard quilt."));
  assert.ok(!isQuitCommand("I quit my job yesterday because of Claude"));
  assert.equal(parseLocalCommand("Could you close both of the tabs")?.label, "Closed 2 tabs");
  assert.equal(parseLocalCommand("close all tabs")?.label, "Closed all tabs");
});

test("dictation: start / end / pieces, and repeated stop", async () => {
  const q = await import("../src/quick.js");
  assert.ok(q.isDictationStart("Could you please write down in the email, Hi Neesh, um"));
  assert.ok(!q.isDictationStart("write an email to my dad saying I will be late"));
  assert.ok(q.isDictationEnd("Okay, that's it.")); assert.ok(!q.isDictationEnd("Done booking the hotel?"));
  assert.deepEqual(q.dictationPieces("Uh thanks a lot. New line Ori"), [{ text: "thanks a lot. " }, { keys: "shift+Return" }, { text: "Ori " }]);
  assert.equal(q.parseLocalCommand("Stop stop stop stop stop stop")?.type, "stop");
});
