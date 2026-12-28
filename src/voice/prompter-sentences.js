// Sentences for "Record my voice" (the teleprompter). The user reads them out loud; each recording + its exact text
// becomes training data for a speech model tuned to their voice. A mix of what they really say to Claude Agent
// (commands, hotels, flights, apps, dates) and ordinary talk, so the model learns the voice, not only the commands.
// Deterministic: the same list every time, so a session can be continued later.

const CITIES = ["London", "Paris", "Rome", "Milan", "Florence", "Venice", "Barcelona", "Madrid", "Lisbon", "Amsterdam", "Berlin", "Munich",
  "Vienna", "Prague", "Zurich", "Geneva", "Athens", "Santorini", "Istanbul", "Dubai", "Abu Dhabi", "Tel Aviv", "Jerusalem", "Eilat", "Tokyo",
  "Kyoto", "Seoul", "Bangkok", "Phuket", "Bali", "Singapore", "Hong Kong", "Sydney", "New York", "Miami", "Los Angeles", "San Francisco",
  "Las Vegas", "Chicago", "Toronto", "Mexico City", "Cancun", "the Maldives", "Marrakech", "Cape Town", "Reykjavik", "Copenhagen", "Stockholm"];
const COUNTRIES = ["Italy", "France", "Spain", "Portugal", "Greece", "Switzerland", "Austria", "Germany", "Japan", "Thailand", "Mexico", "Morocco",
  "Iceland", "Israel", "Croatia", "Turkey", "Indonesia", "Vietnam", "Brazil", "Argentina"];
const HOTELS = ["the Four Seasons", "the Ritz-Carlton", "the Mandarin Oriental", "the Peninsula", "the Waldorf Astoria", "the Aman", "the Rosewood",
  "the Park Hyatt", "the St. Regis", "the Savoy", "the Dorchester", "the Dolder Grand", "the Burj Al Arab", "the Belmond Cipriani",
  "the Shangri-La", "the Bulgari Hotel", "the Six Senses", "the One and Only", "the Edition", "the W Hotel", "the Hilton", "the Marriott"];
const AIRLINES = ["El Al", "Swiss", "Lufthansa", "British Airways", "Emirates", "Qatar Airways", "Turkish Airlines", "Air France", "KLM", "Delta",
  "United", "American Airlines", "Ryanair", "easyJet", "Wizz Air", "Singapore Airlines", "ITA Airways", "Iberia"];
const APPS = ["Spotify", "Discord", "WhatsApp", "Telegram", "Slack", "Zoom", "Chrome", "Vivaldi", "Dia", "Edge", "Firefox", "Word", "Excel",
  "PowerPoint", "Outlook", "Notion", "Obsidian", "Figma", "Photoshop", "VS Code", "Cursor", "Steam", "File Explorer", "Calculator", "Notepad",
  "Settings", "the camera app", "Antigravity", "1Password", "OBS"];
const SITES = ["YouTube", "Gmail", "Google Maps", "Netflix", "Amazon", "Reddit", "Wikipedia", "Instagram", "LinkedIn", "GitHub", "ChatGPT",
  "Ynet", "Twitter", "TikTok", "Airbnb", "Waze", "Google Calendar", "Google Drive", "Booking.com", "Expedia"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ORD = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth",
  "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty first", "twenty second",
  "twenty third", "twenty fourth", "twenty fifth", "twenty sixth", "twenty seventh", "twenty eighth"];
const NUM = ["two", "three", "four", "five", "six"];
const PEOPLE = ["my mom", "my dad", "my sister", "my brother", "my friend", "my teacher", "my boss", "Dana", "Tom", "Noa", "Daniel", "Maya", "Yoni"];
const STARTS = ["", "", "", "Hey Coast, ", "Okay, ", "Can you ", "Could you ", "Please ", "Um, ", "Okay so, ", "Alright, ", "Hey, "];

const TEMPLATES = [
  (r) => `${r.start}find me a five star hotel in ${r.city}`,
  (r) => `${r.start}find me a nice hotel in ${r.country} for ${r.num} people`,
  (r) => `Book a room at ${r.hotel} in ${r.city} from ${r.month} ${r.d1} to the ${r.d2}`,
  (r) => `I want to go to ${r.city} with ${r.person} sometime in ${r.month}`,
  (r) => `Show me the rooms at ${r.hotel}, the ones with a view`,
  (r) => `Can I see the suites? I want the one with breakfast included`,
  (r) => `Find a flight to ${r.city} on ${r.airline} for ${r.num} people`,
  (r) => `Search for flights from Tel Aviv to ${r.city} on ${r.month} ${r.d1}`,
  (r) => `What's the cheapest flight to ${r.country} next month?`,
  (r) => `Open ${r.app} and ${r.appAction}`,
  (r) => `${r.start}open ${r.app}`,
  (r) => `Close ${r.app} please`,
  (r) => `Go to ${r.site} and search for ${r.topic}`,
  (r) => `${r.start}open ${r.site}`,
  (r) => `Write an email to ${r.person} saying ${r.message}`,
  (r) => `Send a WhatsApp message to ${r.person}: ${r.message}`,
  (r) => `Scroll down a bit, then click on the ${r.ord} result`,
  (r) => `Go back to the previous page and close this tab`,
  (r) => `Make the window full screen and turn the volume up`,
  (r) => `Pause the music, I'm on a call with ${r.person}`,
  (r) => `Play my liked songs on Spotify and skip to the next one`,
  (r) => `Set a reminder for ${r.month} ${r.d1} at ${r.time}`,
  (r) => `What's the weather in ${r.city} on ${r.weekday}?`,
  (r) => `How much is ${r.price} in dollars?`,
  (r) => `Compare these two rooms and tell me which one is better`,
  (r) => `Fill in my name and email, but stop before you pay`,
  (r) => `${r.chat}`,
  (r) => `${r.chat}`,
  (r) => `${r.chat}`,
];
const APP_ACTIONS = ["play something chill", "start a new note", "open my last file", "check my messages", "join the meeting", "search for my notes from yesterday"];
const TOPICS = ["pasta carbonara recipes", "the best headphones under three hundred dollars", "Real Madrid highlights", "how to learn piano",
  "cheap flights to Europe", "the history of Rome", "lofi beats to study", "electric scooters", "the new iPhone", "how to make sourdough bread"];
const MESSAGES = ["I'll be home at seven", "I'm running a bit late", "can we move the meeting to Thursday", "thanks for yesterday",
  "I booked the hotel for us", "don't forget the tickets", "happy birthday, love you", "I'll call you back in ten minutes"];
const TIMES = ["eight in the morning", "nine thirty", "noon", "three in the afternoon", "six p.m.", "ten at night"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const PRICES = ["two hundred euros", "eighty pounds", "fifteen hundred shekels", "nine thousand yen", "fifty Swiss francs", "three hundred and forty euros"];
const CHAT = [
  "Honestly I think this one looks way better than the last hotel.",
  "Wait, hold on, my mom is calling me, give me a second.",
  "Okay that was actually really fast, I'm impressed.",
  "No, not that one, the one next to it on the right.",
  "I don't know, maybe we should go in April instead of March.",
  "My friends said the food there is amazing, especially the pasta.",
  "Can you believe it's already almost the end of the year?",
  "We're thinking about going for four or five nights, not more.",
  "I have school tomorrow so I need to go to sleep soon.",
  "That's way too expensive, let's look for something cheaper.",
  "Yeah, yeah, that's exactly what I meant, perfect.",
  "Hmm, I'm not sure, let me think about it for a minute.",
  "The last time we went to Italy it rained the whole week.",
  "I really want a room with a balcony and a sea view.",
  "Bro, look at this, it's clicking everything by itself.",
  "Actually, never mind, let's do it tomorrow morning.",
  "I think the second option is better because it includes breakfast.",
  "It's going to be me, my girlfriend, and two of our friends.",
  "Do they have free cancellation on that room or not?",
  "I need to land before midnight because the train stops running.",
  "Okay, I'm back, sorry about that, let's continue.",
  "Turn it down a little, it's too loud in here.",
  "This is the fourth time I'm asking, please just open it.",
  "I'll pay with my card, but don't click the final button yet.",
  "Let me check my calendar first and then we can book it.",
];

/** Small seeded random (the list must be the same on every run). */
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

export function prompterSentences(count = 1400) {
  const rand = rng(20261226);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const out = [];
  const seen = new Set();
  let guard = 0;
  while (out.length < count && guard++ < count * 20) {
    const d1i = Math.floor(rand() * 20);
    const r = {
      start: pick(STARTS), city: pick(CITIES), country: pick(COUNTRIES), hotel: pick(HOTELS), airline: pick(AIRLINES), app: pick(APPS),
      site: pick(SITES), month: pick(MONTHS), d1: ORD[d1i], d2: ORD[d1i + 1 + Math.floor(rand() * 6)], num: pick(NUM), person: pick(PEOPLE),
      appAction: pick(APP_ACTIONS), topic: pick(TOPICS), message: pick(MESSAGES), ord: pick(ORD.slice(0, 5)), time: pick(TIMES),
      weekday: pick(WEEKDAYS), price: pick(PRICES), chat: pick(CHAT),
    };
    let t = pick(TEMPLATES)(r).trim();
    t = t.charAt(0).toUpperCase() + t.slice(1);
    if (!/[.?!:]$/.test(t)) t += /^(?:(?:hey claude|hey coast|okay|um|alright|hey|okay so),\s*)?(?:can|could) you\b/i.test(t) ? "?" : ".";
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export const wordCount = (list) => list.reduce((n, s) => n + s.split(/\s+/).length, 0);
