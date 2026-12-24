const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { buildReportPage } = require("../src/pkjs/report-page.js");
const {
  dateKeyAt,
  systemTimeZone,
  timezoneSnapshot,
} = require("../src/pkjs/timezone.js");

const STORAGE_KEY = "pebble-pills-phone-state-v1";

function exportedSequences(html, retention) {
  const script = html.match(/<script>([\s\S]+)<\/script>/)[1];
  let content = null;
  const context = {
    document: {
      body: { appendChild() {}, removeChild() {} },
      createElement() { return { click() {} }; },
      getElementById(id) {
        if (id === "history-retention") return { value: retention };
        return { options: [{ getAttribute() { return ""; } }], selectedIndex: 0, style: {} };
      },
    },
    Blob: function Blob(parts) { content = parts.join(""); },
    URL: { createObjectURL() { return "blob:"; }, revokeObjectURL() {} },
    setTimeout() {},
    alert() {},
  };
  vm.runInNewContext(script, context);
  context.saveClearedRecords();
  return content === null ? [] : JSON.parse(content).events.map((event) => event.sequence);
}

function timezoneFingerprint(timeZone) {
  const snapshot = timezoneSnapshot(timeZone, Date.now());
  let fingerprint = (snapshot.offsetMinutes + 12 * 60) >>> 0;
  fingerprint = (fingerprint * 65_599 + snapshot.transitionAt) >>> 0;
  return (
    fingerprint * 65_599
    + snapshot.transitionOffsetMinutes
    + 12 * 60
  ) >>> 0;
}

test("cleared phone history stays clear when retained watch events resync", () => {
  const handlers = {};
  const clearedEvent = {
    installId: "watch",
    sequence: 1,
    slotId: 0,
    scheduledAt: Date.now() - 60_000,
    localDay: "2026-07-28",
    outcome: "taken",
    answeredAt: Date.now() - 59_000,
  };
  let stored = JSON.stringify({
    version: 1,
    events: [clearedEvent],
    settings: null,
    lastSyncAt: null,
    droppedEvents: 0,
    warning: null,
  });

  global.localStorage = {
    getItem(key) {
      return key === STORAGE_KEY ? stored : null;
    },
    setItem(key, value) {
      if (key === STORAGE_KEY) stored = value;
    },
  };
  global.Pebble = {
    addEventListener(name, handler) {
      handlers[name] = handler;
    },
    sendAppMessage() {},
  };

  const indexPath = require.resolve("../src/pkjs/index.js");
  delete require.cache[indexPath];
  try {
    require(indexPath);
    handlers.webviewclosed({
      response: encodeURIComponent(JSON.stringify({ action: "clear_history" })),
    });

    const clearedState = JSON.parse(stored);
    assert.deepEqual(clearedState.events, []);
    assert.ok(clearedState.clearedBefore >= clearedEvent.scheduledAt);

    handlers.appmessage({
      payload: {
        TYPE: 3,
        PAYLOAD: JSON.stringify({
          installId: "watch",
          events: [clearedEvent],
          droppedEvents: 0,
        }),
      },
    });
    assert.deepEqual(JSON.parse(stored).events, []);

    const newEvent = {
      ...clearedEvent,
      sequence: 2,
      scheduledAt: clearedState.clearedBefore + 1,
      answeredAt: clearedState.clearedBefore + 2,
    };
    handlers.appmessage({
      payload: {
        TYPE: 3,
        PAYLOAD: JSON.stringify({
          installId: "watch",
          events: [newEvent],
          droppedEvents: 0,
        }),
      },
    });
    const storedEvent = JSON.parse(stored).events[0];
    assert.equal(storedEvent.sequence, newEvent.sequence);
    assert.equal(storedEvent.homeTimeZone, systemTimeZone());
    assert.equal(storedEvent.takenTimeZone, systemTimeZone());
    assert.equal(storedEvent.localDay, dateKeyAt(systemTimeZone(), newEvent.scheduledAt));
  } finally {
    delete require.cache[indexPath];
    delete global.localStorage;
    delete global.Pebble;
  }
});

test("clears records older than the selected number of Home calendar days", () => {
  const handlers = {};
  const originalDateNow = Date.now;
  const now = Date.UTC(2026, 7, 8, 12);
  const day = 24 * 60 * 60 * 1000;
  const settings = {
    zones: [
      { id: 0, enabled: true, timeZone: "UTC", label: "UTC" },
      { id: 1, enabled: false, timeZone: "UTC", label: "UTC" },
      { id: 2, enabled: false, timeZone: "UTC", label: "UTC" },
      { id: 3, enabled: false, timeZone: "UTC", label: "UTC" },
    ],
  };
  const event = (sequence, localDay) => ({
    installId: "watch",
    sequence,
    slotId: 0,
    scheduledAt: Date.parse(`${localDay}T23:30:00Z`),
    localDay,
    homeTimeZone: "UTC",
    outcome: "no_response",
    answeredAt: null,
  });
  // Today is 2026-08-08, so "last 7 days" is 2026-08-02 through 2026-08-08.
  const oldEvent = event(1, "2026-08-01");
  const recentEvent = event(2, "2026-08-02");
  let stored = JSON.stringify({
    version: 1,
    events: [oldEvent, recentEvent],
    settings,
    lastSyncAt: null,
    droppedEvents: 2,
    warning: null,
    clearedBefore: 0,
  });

  Date.now = () => now;
  global.localStorage = {
    getItem() { return stored; },
    setItem(key, value) { if (key === STORAGE_KEY) stored = value; },
  };
  global.Pebble = {
    addEventListener(name, handler) { handlers[name] = handler; },
    sendAppMessage() {},
  };

  const indexPath = require.resolve("../src/pkjs/index.js");
  delete require.cache[indexPath];
  try {
    require(indexPath);
    const exported = exportedSequences(buildReportPage(JSON.parse(stored)), "7");
    handlers.webviewclosed({
      response: encodeURIComponent(JSON.stringify({
        action: "clear_history",
        retentionDays: 7,
      })),
    });

    let state = JSON.parse(stored);
    assert.deepEqual(state.events.map((stored) => stored.sequence), [2]);
    assert.deepEqual(exported, [1], "page export selects exactly what the phone clears");
    assert.equal(state.clearedThroughDay, "2026-08-01");
    assert.equal(state.droppedEvents, 2);

    handlers.appmessage({
      payload: {
        TYPE: 3,
        PAYLOAD: JSON.stringify({
          installId: "watch",
          events: [oldEvent, { ...event(3, "2026-08-03"), localDay: "2026-08-03" }],
          droppedEvents: 2,
        }),
      },
    });
    state = JSON.parse(stored);
    assert.deepEqual(state.events.map((stored) => stored.sequence), [2, 3]);

    stored = JSON.stringify({
      version: 1,
      events: [event(4, "2026-07-09"), event(5, "2026-07-10")],
      settings,
      lastSyncAt: null,
      droppedEvents: 0,
      warning: null,
      clearedBefore: 0,
    });
    handlers.webviewclosed({
      response: encodeURIComponent(JSON.stringify({
        action: "clear_history",
        retentionDays: 30,
      })),
    });
    state = JSON.parse(stored);
    assert.deepEqual(state.events.map((stored) => stored.sequence), [5]);
    assert.equal(state.clearedThroughDay, "2026-07-09");

    handlers.webviewclosed({
      response: encodeURIComponent(JSON.stringify({ action: "clear_history", retentionDays: 14 })),
    });
    assert.deepEqual(JSON.parse(stored).events.map((stored) => stored.sequence), [5]);
  } finally {
    delete require.cache[indexPath];
    delete global.localStorage;
    delete global.Pebble;
    Date.now = originalDateNow;
  }
});

test("resync preserves the original Home day and selected taken timezone", (t) => {
  const handlers = {};
  const event = {
    installId: "watch",
    sequence: 9,
    slotId: 0,
    scheduledAt: Date.UTC(2026, 7, 2, 14),
    localDay: "2026-08-03",
    homeTimeZone: "Australia/Sydney",
    takenTimeZone: "Asia/Tokyo",
    outcome: "taken",
    answeredAt: Date.UTC(2026, 7, 2, 14, 5),
  };
  t.mock.method(Date, "now", () => event.answeredAt + 60_000);
  let stored = JSON.stringify({
    version: 1,
    events: [event],
    settings: {
      zones: [
        { id: 0, enabled: true, timeZone: "Europe/Madrid", label: "MADRID" },
        { id: 1, enabled: true, timeZone: "Asia/Tokyo", label: "TOKYO" },
        { id: 2, enabled: false, timeZone: "UTC", label: "UTC" },
        { id: 3, enabled: false, timeZone: "UTC", label: "UTC" },
      ],
    },
    lastSyncAt: null,
    droppedEvents: 0,
    warning: null,
    clearedBefore: 0,
  });

  global.localStorage = {
    getItem() { return stored; },
    setItem(key, value) { if (key === STORAGE_KEY) stored = value; },
  };
  global.Pebble = {
    addEventListener(name, handler) { handlers[name] = handler; },
    sendAppMessage() {},
  };

  const indexPath = require.resolve("../src/pkjs/index.js");
  delete require.cache[indexPath];
  try {
    require(indexPath);
    handlers.appmessage({
      payload: {
        TYPE: 3,
        PAYLOAD: JSON.stringify({
          installId: "watch",
          events: [{
            installId: "watch",
            sequence: 9,
            slotId: 0,
            scheduledAt: event.scheduledAt,
            localDay: "2026-08-02",
            outcome: "taken",
            answeredAt: event.answeredAt,
          }],
          droppedEvents: 0,
        }),
      },
    });

    const resynced = JSON.parse(stored).events[0];
    assert.equal(resynced.homeTimeZone, "Australia/Sydney");
    assert.equal(resynced.localDay, "2026-08-03");
    assert.equal(resynced.takenTimeZone, "Asia/Tokyo");
  } finally {
    delete require.cache[indexPath];
    delete global.localStorage;
    delete global.Pebble;
  }
});

for (const useDigits of [undefined, false, true, "mixed"]) {
  const mixed = useDigits === "mixed";
  const legacyDigits = mixed ? false : useDigits;
  test(`saving phone settings confirms digit mode ${useDigits} after delivery`, () => {
    const handlers = {};
    const sent = [];
    let stored = null;

    global.localStorage = {
      getItem() {
        return stored;
      },
      setItem(key, value) {
        if (key === STORAGE_KEY) stored = value;
      },
    };
    global.Pebble = {
      addEventListener(name, handler) {
        handlers[name] = handler;
      },
      sendAppMessage(message, success) {
        sent.push({ message, success });
      },
    };

    const indexPath = require.resolve("../src/pkjs/index.js");
    delete require.cache[indexPath];
    try {
      require(indexPath);
      handlers.webviewclosed({
        response: encodeURIComponent(JSON.stringify({
          action: "save_settings",
          appearance: "dark",
          display: {
            horizontal: 1,
            vertical: 1,
            fontSize: 2,
            useDigits: legacyDigits,
            textColor: 12,
            backgroundColor: 19,
          },
          zones: [
            { id: 0, enabled: true, timeZone: "Australia/Sydney", label: "SYDNEY", textColor: 12, backgroundColor: 19 },
            { id: 1, enabled: true, timeZone: mixed ? "Australia/Sydney" : "Europe/London", useDigits: mixed ? true : undefined, label: "LONDON", textColor: 1, backgroundColor: 10 },
            { id: 2, enabled: true, timeZone: mixed ? "UTC" : "Asia/Tokyo", label: "TOKYO", textColor: 1, backgroundColor: 13 },
            { id: 3, enabled: false, timeZone: "America/New_York", label: "NEW YORK", textColor: 1, backgroundColor: 17 },
          ],
          slots: [
            { id: 0, hour: 8, minute: 0, enabled: true },
            { id: 1, hour: 12, minute: 0, enabled: true },
            { id: 2, hour: 18, minute: 0, enabled: true },
            { id: 3, hour: 22, minute: 0, enabled: true },
          ],
        })),
      });

      assert.equal(sent.length, 1);
      assert.equal(sent[0].message.TYPE, 8);
      assert.equal(sent[0].message.USE_DIGITS, useDigits === true ? 1 : 0);
      assert.equal(sent[0].message.TZ_DIGITS_MASK, mixed ? 2 : legacyDigits === true ? 15 : 0);
      assert.equal(sent[0].message.TZ_0_ENABLED, 1);
      assert.equal(sent[0].message.TZ_0_LABEL, "SYDNEY");
      assert.equal(sent[0].message.TZ_0_TEXT_COLOR, 12);
      assert.equal(sent[0].message.TZ_0_BACKGROUND_COLOR, 19);
      assert.equal(sent[0].message.TZ_1_LABEL, "LONDON");
      assert.equal(sent[0].message.TZ_2_LABEL, "TOKYO");
      assert.equal(sent[0].message.TZ_3_ENABLED, 0);
      const zone = timezoneSnapshot("Australia/Sydney", Date.now());
      assert.equal(sent[0].message.TZ_0_UTC_OFFSET_MINUTES, zone.offsetMinutes);
      assert.equal(sent[0].message.TZ_0_TRANSITION_AT, zone.transitionAt);
      assert.equal(
        sent[0].message.TZ_0_TRANSITION_OFFSET_MINUTES,
        zone.transitionOffsetMinutes,
      );
      assert.equal(JSON.parse(stored).appearance, "dark");
      sent[0].success();
      assert.equal(sent.length, 2);
      assert.equal(sent[1].message.TYPE, 7);
      const fingerprints = JSON.parse(stored).pendingSettings.zoneFingerprints;

      const snapshot = (homeTextColor, homeBackgroundColor, digits = useDigits === true) => ({
        installId: "watch",
        revision: 2,
        droppedEvents: 0,
        hour12: false,
        display: {
          horizontal: 1,
          vertical: 1,
          fontSize: 2,
          useDigits: digits,
          textColor: homeTextColor,
          backgroundColor: homeBackgroundColor,
        },
        zones: [
          { id: 0, enabled: true, label: "SYDNEY", textColor: homeTextColor, backgroundColor: homeBackgroundColor, timezoneFingerprint: fingerprints[0] },
          { id: 1, enabled: true, useDigits: mixed ? true : undefined, label: "LONDON", textColor: 1, backgroundColor: 10, timezoneFingerprint: fingerprints[1] },
          { id: 2, enabled: true, label: "TOKYO", textColor: 1, backgroundColor: 13, timezoneFingerprint: fingerprints[2] },
          { id: 3, enabled: false, label: "NEW YORK", textColor: 1, backgroundColor: 17, timezoneFingerprint: fingerprints[3] },
        ],
        slots: [
          { id: 0, hour: 8, minute: 0, enabled: true },
          { id: 1, hour: 12, minute: 0, enabled: true },
          { id: 2, hour: 18, minute: 0, enabled: true },
          { id: 3, hour: 22, minute: 0, enabled: true },
        ],
      });
      handlers.appmessage({
        payload: { TYPE: 5, PAYLOAD: JSON.stringify(snapshot(5, 1)) },
      });
      let state = JSON.parse(stored);
      assert.equal(state.settings.zones[0].textColor, 12);
      assert.equal(state.settings.zones[0].backgroundColor, 19);
      assert.match(state.warning, /did not apply/);

      handlers.appmessage({
        payload: { TYPE: 5, PAYLOAD: JSON.stringify(snapshot(12, 19, useDigits !== true)) },
      });
      state = JSON.parse(stored);
      assert.ok(state.pendingSettings);
      assert.match(state.warning, /did not apply/);

      if (mixed) {
        const wrong = snapshot(12, 19);
        wrong.zones[1].useDigits = false;
        handlers.appmessage({ payload: { TYPE: 5, PAYLOAD: JSON.stringify(wrong) } });
        assert.ok(JSON.parse(stored).pendingSettings);
      }
      handlers.appmessage({
        payload: { TYPE: 5, PAYLOAD: JSON.stringify(snapshot(12, 19)) },
      });
      state = JSON.parse(stored);
      assert.equal(state.pendingSettings, null);
      assert.equal(state.settings.zones[0].textColor, 12);
      assert.equal(state.settings.zones[0].backgroundColor, 19);
      assert.equal(state.warning, null);
      assert.equal(state.settings.display.useDigits, useDigits === true);

      assert.deepEqual(state.settings.zones.map((zone) => zone.useDigits),
        mixed ? [false, true, false, false] : Array(4).fill(legacyDigits === true));
      for (const invalid of [1, "true", null, {}]) {
        const before = sent.length;
        handlers.webviewclosed({
          response: encodeURIComponent(JSON.stringify({
            action: "save_settings",
            appearance: "dark",
            display: { ...state.settings.display, useDigits: invalid },
            zones: state.settings.zones,
            slots: state.settings.slots,
          })),
        });
        assert.equal(sent.length, before);
        assert.equal(JSON.parse(stored).settings.display.useDigits, useDigits === true);
        handlers.webviewclosed({
          response: encodeURIComponent(JSON.stringify({
            action: "save_settings", appearance: "dark", display: state.settings.display,
            zones: state.settings.zones.map((zone, index) => index === 1 ? { ...zone, useDigits: invalid } : zone),
            slots: state.settings.slots,
          })),
        });
        assert.equal(sent.length, before);
      }
    } finally {
      delete require.cache[indexPath];
      delete global.localStorage;
      delete global.Pebble;
    }
  });
}

test("keeps pending settings when only the timezone was not applied", () => {
  const handlers = {};
  const sent = [];
  const display = {
    horizontal: 1,
    vertical: 1,
    fontSize: 2,
    textColor: 1,
    backgroundColor: 19,
  };
  const slots = [
    { id: 0, hour: 8, minute: 0, enabled: true },
    { id: 1, hour: 12, minute: 0, enabled: true },
    { id: 2, hour: 18, minute: 0, enabled: true },
    { id: 3, hour: 22, minute: 0, enabled: true },
  ];
  const oldZones = [
    { id: 0, enabled: true, timeZone: "Australia/Sydney", label: "SYDNEY", textColor: 1, backgroundColor: 19 },
    { id: 1, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 10 },
    { id: 2, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 10 },
    { id: 3, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 10 },
  ];
  const newZones = oldZones.map((zone, index) => ({
    ...zone,
    timeZone: index === 0 ? "Australia/Brisbane" : zone.timeZone,
  }));
  let stored = JSON.stringify({
    version: 1,
    events: [],
    settings: {
      installId: "watch",
      revision: 1,
      droppedEvents: 0,
      hour12: false,
      display,
      zones: oldZones,
      slots,
    },
    lastSyncAt: null,
    droppedEvents: 0,
    warning: null,
    clearedBefore: 0,
    appearance: "auto",
  });

  global.localStorage = {
    getItem() { return stored; },
    setItem(key, value) { if (key === STORAGE_KEY) stored = value; },
  };
  global.Pebble = {
    addEventListener(name, handler) { handlers[name] = handler; },
    sendAppMessage(message) { sent.push(message); },
  };

  const indexPath = require.resolve("../src/pkjs/index.js");
  delete require.cache[indexPath];
  try {
    require(indexPath);
    handlers.webviewclosed({
      response: encodeURIComponent(JSON.stringify({
        action: "save_settings",
        appearance: "auto",
        display,
        zones: newZones,
        slots,
      })),
    });

    assert.equal(sent[0].TYPE, 8);
    let state = JSON.parse(stored);
    const expectedFingerprints = state.pendingSettings.zoneFingerprints;
    const oldFingerprint = timezoneFingerprint("Australia/Sydney");
    assert.notEqual(oldFingerprint, expectedFingerprints[0]);
    const snapshot = {
      installId: "watch",
      revision: 2,
      droppedEvents: 0,
      hour12: false,
      display,
      zones: oldZones.map((zone, index) => ({
        id: zone.id,
        enabled: zone.enabled,
        label: zone.label,
        textColor: zone.textColor,
        backgroundColor: zone.backgroundColor,
        timezoneFingerprint: index === 0
          ? oldFingerprint
          : expectedFingerprints[index],
      })),
      slots,
    };

    handlers.appmessage({
      payload: { TYPE: 5, PAYLOAD: JSON.stringify(snapshot) },
    });
    state = JSON.parse(stored);
    assert.equal(state.pendingSettings.response.zones[0].timeZone, "Australia/Brisbane");
    assert.match(state.warning, /did not apply/);

    snapshot.zones[0].timezoneFingerprint = expectedFingerprints[0];
    handlers.appmessage({
      payload: { TYPE: 5, PAYLOAD: JSON.stringify(snapshot) },
    });
    state = JSON.parse(stored);
    assert.equal(state.pendingSettings, null);
    assert.equal(state.settings.zones[0].timeZone, "Australia/Brisbane");
  } finally {
    delete require.cache[indexPath];
    delete global.localStorage;
    delete global.Pebble;
  }
});

test("ignores an old retry after newer watch settings are saved", () => {
  const handlers = {};
  const sent = [];
  const scheduled = [];
  const originalSetTimeout = global.setTimeout;
  let stored = null;
  let settingsAttempts = 0;

  global.localStorage = {
    getItem() { return stored; },
    setItem(key, value) { if (key === STORAGE_KEY) stored = value; },
  };
  global.Pebble = {
    addEventListener(name, handler) { handlers[name] = handler; },
    sendAppMessage(message, success, failure) {
      sent.push(message);
      if (message.TYPE !== 8) return;
      settingsAttempts += 1;
      if (settingsAttempts === 1) {
        failure();
      } else {
        success();
      }
    },
  };
  global.setTimeout = (callback, delay) => {
    scheduled.push({ callback, delay });
    return { unref() {} };
  };

  const indexPath = require.resolve("../src/pkjs/index.js");
  delete require.cache[indexPath];
  try {
    const response = (backgroundColor) => ({
      action: "save_settings",
      appearance: "auto",
      display: { horizontal: 1, vertical: 1, fontSize: 2, textColor: 1, backgroundColor },
      zones: [
        { id: 0, enabled: true, timeZone: "Australia/Sydney", label: "SYDNEY", textColor: 1, backgroundColor },
        { id: 1, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 10 },
        { id: 2, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 10 },
        { id: 3, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 10 },
      ],
      slots: [
        { id: 0, hour: 8, minute: 0, enabled: true },
        { id: 1, hour: 12, minute: 0, enabled: true },
        { id: 2, hour: 18, minute: 0, enabled: true },
        { id: 3, hour: 22, minute: 0, enabled: true },
      ],
    });
    require(indexPath);
    handlers.webviewclosed({
      response: encodeURIComponent(JSON.stringify(response(9))),
    });

    assert.equal(settingsAttempts, 1);
    assert.match(JSON.parse(stored).warning, /retry/i);
    assert.equal(scheduled[0].delay, 1_000);

    handlers.webviewclosed({
      response: encodeURIComponent(JSON.stringify(response(17))),
    });

    assert.equal(settingsAttempts, 2);
    assert.equal(sent[1].TZ_0_BACKGROUND_COLOR, 17);
    assert.equal(sent.at(-1).TYPE, 7);

    scheduled[0].callback();

    assert.equal(settingsAttempts, 2);
    assert.equal(JSON.parse(stored).warning, null);
    assert.equal(
      JSON.parse(stored).pendingSettings.response.zones[0].backgroundColor,
      17,
    );
  } finally {
    delete require.cache[indexPath];
    delete global.localStorage;
    delete global.Pebble;
    global.setTimeout = originalSetTimeout;
  }
});

test("rejects an unresolvable saved timezone and stores a report warning", () => {
  const handlers = {};
  const sent = [];
  let stored = null;

  global.localStorage = {
    getItem() { return stored; },
    setItem(key, value) { if (key === STORAGE_KEY) stored = value; },
  };
  global.Pebble = {
    addEventListener(name, handler) { handlers[name] = handler; },
    sendAppMessage(message) { sent.push(message); },
  };

  const indexPath = require.resolve("../src/pkjs/index.js");
  delete require.cache[indexPath];
  try {
    require(indexPath);
    handlers.webviewclosed({
      response: encodeURIComponent(JSON.stringify({
        action: "save_settings",
        appearance: "auto",
        display: { horizontal: 1, vertical: 1, fontSize: 2, textColor: 0, backgroundColor: 1 },
        zones: [
          { id: 0, enabled: true, timeZone: "Not/A_Zone", label: "HOME", textColor: 0, backgroundColor: 1 },
          { id: 1, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 4 },
          { id: 2, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 4 },
          { id: 3, enabled: false, timeZone: "UTC", label: "UTC", textColor: 1, backgroundColor: 4 },
        ],
        slots: [
          { id: 0, hour: 8, minute: 0, enabled: true },
          { id: 1, hour: 12, minute: 0, enabled: false },
          { id: 2, hour: 18, minute: 0, enabled: false },
          { id: 3, hour: 22, minute: 0, enabled: false },
        ],
      })),
    });

    const state = JSON.parse(stored);
    assert.equal(state.settings, null);
    assert.match(state.warning, /timezone.*Not\/A_Zone.*not saved/i);
    assert.deepEqual(sent, []);
  } finally {
    delete require.cache[indexPath];
    delete global.localStorage;
    delete global.Pebble;
  }
});

test("phone bridge refreshes named timezone before requesting watch sync", () => {
  const handlers = {};
  const sent = [];
  const stored = JSON.stringify({
    version: 1,
    events: [],
    settings: {
      alternate: {
        timeZone: "Europe/London",
        label: "LONDON",
        textColor: 0,
        backgroundColor: 7,
      },
    },
    lastSyncAt: null,
    droppedEvents: 0,
    warning: null,
    clearedBefore: 0,
  });

  global.localStorage = {
    getItem() {
      return stored;
    },
    setItem() {},
  };
  global.Pebble = {
    addEventListener(name, handler) {
      handlers[name] = handler;
    },
    sendAppMessage(message, success) {
      sent.push(message);
      if (success) success();
    },
  };

  const indexPath = require.resolve("../src/pkjs/index.js");
  delete require.cache[indexPath];
  try {
    require(indexPath);
    handlers.ready();

    assert.equal(sent[0].TYPE, 9);
    assert.equal(sent[0].TZ_1_LABEL, "LONDON");
    assert.equal(sent[1].TYPE, 7);
  } finally {
    delete require.cache[indexPath];
    delete global.localStorage;
    delete global.Pebble;
  }
});

test("phone bridge retries when named timezone cannot be resolved", () => {
  const handlers = {};
  const sent = [];
  const scheduled = [];
  const originalSetTimeout = global.setTimeout;
  const originalClearTimeout = global.clearTimeout;
  const stored = JSON.stringify({
    version: 1,
    events: [],
    settings: {
      alternate: {
        timeZone: "Not/A_Zone",
        label: "UNKNOWN",
        textColor: 0,
        backgroundColor: 7,
      },
    },
    lastSyncAt: null,
    droppedEvents: 0,
    warning: null,
    clearedBefore: 0,
  });

  global.localStorage = {
    getItem() {
      return stored;
    },
    setItem() {},
  };
  global.Pebble = {
    addEventListener(name, handler) {
      handlers[name] = handler;
    },
    sendAppMessage(message) {
      sent.push(message);
    },
  };
  global.setTimeout = (callback, delay) => {
    scheduled.push({ callback, delay });
    return { unref() {} };
  };
  global.clearTimeout = () => {};

  const indexPath = require.resolve("../src/pkjs/index.js");
  delete require.cache[indexPath];
  try {
    require(indexPath);
    handlers.ready();

    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].delay, 60_000);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].TYPE, 7);
  } finally {
    delete require.cache[indexPath];
    delete global.localStorage;
    delete global.Pebble;
    global.setTimeout = originalSetTimeout;
    global.clearTimeout = originalClearTimeout;
  }
});
