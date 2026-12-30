import test from "node:test";
import assert from "node:assert/strict";
import { tabSwitchTarget, pickTab, isBackgroundMonologue } from "../src/tabs.js";

test("tab switch phrases", () => {
  assert.equal(tabSwitchTarget("switch tab to Google"), "google");
  assert.equal(tabSwitchTarget("Switch tabs to YouTube."), "youtube");
  assert.equal(tabSwitchTarget("Hey Claude, switch to the YouTube tab"), "youtube");
  assert.equal(tabSwitchTarget("go back to my Gmail tab please"), "gmail");
  assert.equal(tabSwitchTarget("can you open the Netflix tab"), "netflix");
  assert.equal(tabSwitchTarget("switch over to Google Docs"), "google docs");
  assert.equal(tabSwitchTarget("switch tab"), null);
  assert.equal(tabSwitchTarget("switch to the next tab"), null);
  assert.equal(tabSwitchTarget("open YouTube"), null);
  assert.equal(tabSwitchTarget("go to google.com"), null);
  assert.equal(tabSwitchTarget("switch to the tab where I was reading about the best hotels in Rome"), null);
});

const tabs = [
  { browser: "Google Chrome", w: 1, t: 1, title: "Google Docs - Trip plan", url: "https://docs.google.com/document/d/1", active: true },
  { browser: "Google Chrome", w: 1, t: 2, title: "Google", url: "https://www.google.com/", active: false },
  { browser: "Google Chrome", w: 1, t: 3, title: "Inbox (3) - ori@example.com - Gmail", url: "https://mail.google.com/mail/u/0/#inbox", active: false },
  { browser: "Safari", w: 1, t: 1, title: "Lo-fi beats - YouTube", url: "https://www.youtube.com/watch?v=x", active: true },
  { browser: "Google Chrome", w: 2, t: 1, title: "Settings", url: "chrome://settings/", active: true },
];

test("pickTab prefers the site's address, then the title", () => {
  assert.equal(pickTab(tabs, "google").t, 2);
  assert.equal(pickTab(tabs, "Google").url, "https://www.google.com/");
  assert.equal(pickTab(tabs, "you tube").browser, "Safari");
  assert.equal(pickTab(tabs, "gmail").t, 3);
  assert.equal(pickTab(tabs, "google docs").t, 1);
  assert.equal(pickTab(tabs, "trip plan").t, 1);
  assert.equal(pickTab(tabs, "netflix"), null);
  assert.equal(pickTab([], "google"), null);
  assert.equal(pickTab(tabs, "x"), null);
});

test("Windows tabs have titles only", () => {
  const win = [{ hwnd: 5, title: "Google", url: "" }, { hwnd: 5, title: "YouTube", url: "" }];
  assert.equal(pickTab(win, "youtube").title, "YouTube");
});

test("long talk from the speakers is ignored, requests are not", () => {
  const video = "And that's why the market has been moving so much this year. Analysts expect the trend to continue into the next quarter, especially with rates where they are. Let's take a look at what this means for your portfolio.";
  assert.equal(isBackgroundMonologue(video), true);
  assert.equal(isBackgroundMonologue("So what we are going to do today is look at three different ways to cook rice, and each one gives you a slightly different texture, which matters a lot."), true);
  assert.equal(isBackgroundMonologue("Hey Claude, find me a five star hotel in Paris for the twentieth to the twenty fifth of September with a pool and a view of the Eiffel Tower."), false);
  assert.equal(isBackgroundMonologue("Can you find me a five star hotel in Paris for the twentieth to the twenty fifth of September with a pool and a view of the Eiffel Tower please."), false);
  assert.equal(isBackgroundMonologue("Open YouTube and play some lo-fi music."), false);
  assert.equal(isBackgroundMonologue("Okay so open Gmail. Then write to Neesh. Say hi."), false);
  assert.equal(isBackgroundMonologue("We're going to London around September 20th to the 25th."), false); // short: kept as an aside
});
