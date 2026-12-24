var timezone = require("./timezone");
var colorSchemes = require("./color-schemes");
var rules = require("./rules");
var history = require("./history");
var pageScript = require("./page-script");
var normaliseZones = timezone.normaliseZones;
var APPEARANCES = ["auto", "light", "dark"];

/**
 * Escapes HTML special characters in a value converted to a string.
 * @param {*} value - The value to escape.
 * @return {string} The HTML-escaped string.
 */
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Formats a value with a leading zero when it is less than 10.
 * @param {number} value - The value to format.
 * @return {string} The value as a string, prefixed with `0` when less than 10.
 */
function pad2(value) {
  return value < 10 ? "0" + value : String(value);
}

function expectedEvents(events, homeTimeZone) {
  var byExpectedDose = {};
  events.forEach(function (event) {
    var eventHomeTimeZone = event.homeTimeZone || homeTimeZone;
    var homeDay = event.localDay
      || timezone.dateKeyAt(eventHomeTimeZone, event.scheduledAt)
      || timezone.dateKeyAt("UTC", event.scheduledAt);
    if (!homeDay) return;
    var key = homeDay + ":" + event.slotId;
    var previous = byExpectedDose[key];
    var candidate = Object.assign({}, event, {
      homeTimeZone: eventHomeTimeZone,
      localDay: homeDay,
      takenTimeZone: event.takenTimeZone || event.homeTimeZone || homeTimeZone,
    });
    if (!previous || previous.outcome !== "taken" && candidate.outcome === "taken") {
      byExpectedDose[key] = candidate;
    }
  });
  return Object.keys(byExpectedDose).map(function (key) {
    return byExpectedDose[key];
  }).sort(function (left, right) {
    return left.scheduledAt - right.scheduledAt;
  });
}

/**
 * Counts scheduled events by outcome.
 * @param {Array<Object>} events - The events to classify.
 * @return {{scheduled: number, taken: number, skipped: number, noResponse: number}} Counts for each outcome category.
 */
function countOutcomes(events) {
  var counts = { scheduled: events.length, taken: 0, skipped: 0, noResponse: 0 };
  events.forEach(function (event) {
    if (event.outcome === "taken") {
      counts.taken += 1;
    } else if (event.outcome === "skipped") {
      counts.skipped += 1;
    } else {
      counts.noResponse += 1;
    }
  });
  return counts;
}

/**
 * Renders an HTML card showing event outcome counts and the taken percentage.
 * @param {string} title - The card heading.
 * @param {Object} counts - Outcome counts used to calculate the percentage.
 * @returns {string} The HTML summary card.
 */
function summaryCard(title, counts) {
  var percentage = counts.scheduled === 0
    ? "—"
    : Math.round(counts.taken * 100 / counts.scheduled) + "%";
  return "<section class=card><h2>" + escapeHtml(title) + "</h2>"
    + "<div class=percentage>" + escapeHtml(percentage) + "</div>"
    + "<p><strong>" + escapeHtml(counts.taken) + "</strong> taken · "
    + "<strong>" + escapeHtml(counts.scheduled - counts.taken) + "</strong> not taken</p></section>";
}

/**
 * Converts an outcome value into its display label.
 * @param {*} outcome - The outcome value to label.
 * @return {string} The corresponding display label.
 */
function outcomeLabel(outcome) {
  if (outcome === "taken") {
    return "Taken";
  }
  return "Not taken";
}

/**
 * Renders reminder outcomes grouped by local day as expandable HTML detail sections.
 * @param {Array} events - Reminder outcome events to include.
 * @param {Array<Object>} zones - Normalised zone objects; the first supplies Home context for local-day groups and enabled zones supply Taken-time choices.
 * @return {string} HTML containing daily outcome details, or an empty-state message when no events are provided.
 */
function dailyDetails(events, zones) {
  var homeZone = zones[0];
  var enabledZones = zones.filter(function (zone) { return zone.enabled; });
  var days = {};
  events.forEach(function (event) {
    days[event.localDay] = days[event.localDay] || [];
    days[event.localDay].push(event);
  });

  var dayKeys = Object.keys(days).sort().reverse();
  if (dayKeys.length === 0) {
    return "<p class=empty>No reminder outcomes synced yet.</p>";
  }

  return dayKeys.map(function (day) {
    var dayEvents = days[day].sort(function (left, right) {
      return left.slotId - right.slotId;
    });
    var counts = countOutcomes(dayEvents);
    var rows = dayEvents.map(function (event) {
      var eventHomeTimeZone = event.homeTimeZone || homeZone.timeZone;
      var time = timezone.timeLabelAt(eventHomeTimeZone, event.scheduledAt) || "—";
      var takenTime = "—";
      var answered = typeof event.answeredAt === "number" && isFinite(event.answeredAt)
        && event.answeredAt > 0;
      if (event.outcome === "taken" && answered) {
        var selectedZone = event.takenTimeZone || homeZone.timeZone;
        if (!enabledZones.some(function (zone) { return zone.timeZone === selectedZone; })) {
          selectedZone = homeZone.timeZone;
        }
        var identity = history.eventIdentity(event);
        var zoneOptions = enabledZones.map(function (zone) {
          var zoneDay = timezone.dateKeyAt(zone.timeZone, event.answeredAt) || "—";
          var zoneTime = timezone.timeLabelAt(zone.timeZone, event.answeredAt) || "";
          return "<option value='" + escapeHtml(zone.timeZone) + "'"
            + (zone.timeZone === selectedZone ? " selected" : "") + ">"
            + escapeHtml(zone.label + " — " + (zoneDay + " " + zoneTime).trim())
            + "</option>";
        }).join("");
        takenTime = "<select class=taken-zone data-identity='" + escapeHtml(identity)
          + "' data-initial='" + escapeHtml(selectedZone) + "'>"
          + zoneOptions + "</select>";
      }
      return "<tr><th scope=row>Pill " + escapeHtml(event.slotId + 1) + "</th><td>"
        + escapeHtml(time) + "</td><td>" + escapeHtml(outcomeLabel(event.outcome))
        + "</td><td>" + takenTime + "</td></tr>";
    }).join("");
    return "<details><summary><strong>" + escapeHtml(day) + "</strong> — "
      + escapeHtml(counts.taken + "/" + counts.scheduled) + " taken</summary>"
      + "<table><thead><tr><th>Pill</th><th>Home time</th><th>Status</th><th>Taken time</th></tr></thead>"
      + "<tbody>" + rows + "</tbody></table></details>";
  }).join("");
}

/**
 * Builds an HTML card displaying the current reminder settings.
 * @param {Object} settings - The settings snapshot containing reminder slots and hour-format preferences.
 * @param {string} appearance - The phone report appearance mode.
 * @param {Array<string>} timeZones - Available timezone names, including saved aliases.
 * @return {string} The rendered settings card HTML.
 */
function settingsSection(settings, appearance, timeZones) {
  var fallbackSlots = [8, 12, 18, 22].map(function (hour, id) {
    return { id: id, hour: hour, minute: 0, enabled: true };
  });
  var slots = settings && Array.isArray(settings.slots) && settings.slots.length === rules.SLOT_COUNT
    && settings.slots.every(function (slot) {
      return slot && Number.isInteger(slot.hour) && Number.isInteger(slot.minute);
    })
    ? settings.slots
    : fallbackSlots;
  var display = settings && settings.display ? settings.display : {
    horizontal: 1,
    vertical: 1,
    fontSize: 2,
    textColor: 0,
    backgroundColor: 1,
  };
  var zones = normaliseZones(settings);
  function options(values, selected) {
    return values.map(function (entry) {
      return "<option value=" + escapeHtml(entry[0])
        + (entry[0] === selected ? " selected" : "") + ">"
        + escapeHtml(entry[1]) + "</option>";
    }).join("");
  }
  var reminderRows = slots.map(function (slot, index) {
    return "<div class='reminder configurable-row' id=slot-row-" + index
      + (slot.enabled ? "" : " hidden") + "><label for=slot-" + index + "-time>Pill "
      + (index + 1) + "</label><input id=slot-" + index
      + "-time type=time required value='" + escapeHtml(pad2(slot.hour) + ":"
      + pad2(slot.minute)) + "'><label class=toggle><input id=slot-" + index
      + "-enabled type=checkbox" + (slot.enabled ? " checked" : "")
      + " onchange=hideUnchecked('slot'," + index + ")> Enabled</label></div>";
  }).join("");
  function schemeOptions(zone) {
    var currentScheme = colorSchemes.findScheme(zone.textColor, zone.backgroundColor);
    var currentOption = "";
    if (!currentScheme) {
      var currentText = colorSchemes.colorForId(zone.textColor);
      var currentBackground = colorSchemes.colorForId(zone.backgroundColor);
      currentOption = "<option value='" + escapeHtml(zone.textColor + "," + zone.backgroundColor)
        + "' data-text='" + escapeHtml(currentText.css) + "' data-background='"
        + escapeHtml(currentBackground.css) + "' selected>Current colours</option>";
    }
    return currentOption + colorSchemes.SCHEMES.map(function (scheme) {
      var text = colorSchemes.colorForId(scheme.textColor);
      var background = colorSchemes.colorForId(scheme.backgroundColor);
      return "<option value='" + escapeHtml(scheme.textColor + "," + scheme.backgroundColor)
        + "' data-text='" + escapeHtml(text.css) + "' data-background='" + escapeHtml(background.css) + "'"
        + (currentScheme && scheme.id === currentScheme.id ? " selected" : "") + ">"
        + escapeHtml(scheme.name) + "</option>";
    }).join("");
  }
  var zoneRows = zones.map(function (zone, index) {
    var enabledControl = index === 0
      ? "<input id=zone-0-enabled type=hidden value=1>"
      : "<label class=toggle><input id=zone-" + index + "-enabled type=checkbox"
        + (zone.enabled ? " checked" : "") + " onchange=hideUnchecked('zone'," + index
        + ")> Displayed</label>";
    var heading = index === 0 ? "Home — " + zone.label : zone.label;
    return "<div class='timezone configurable-row' id=zone-row-" + index
      + (zone.enabled ? "" : " hidden") + "><h3>" + escapeHtml(heading)
      + "</h3>" + enabledControl + "<label for=zone-" + index + "-search>Search timezones</label>"
      + "<input id=zone-" + index + "-search type=text autocomplete=off placeholder='City or timezone, e.g. sydny'"
      + " aria-describedby=zone-" + index + "-matches oninput=filterTimeZones(" + index + ")>"
      + "<p class=muted id=zone-" + index + "-matches role=status aria-live=polite>Type to filter, then choose a timezone.</p>"
      + "<label for=zone-" + index + "-time-zone>Timezone</label>"
      + "<select id=zone-" + index + "-time-zone onchange=selectTimeZone(" + index + ")>"
      + timeZones.map(function (name) {
        return "<option value='" + escapeHtml(name) + "'"
          + (name === zone.timeZone ? " selected" : "") + ">" + escapeHtml(name) + "</option>";
      }).join("") + "</select><label for=zone-" + index + "-label>Label</label>"
      + "<input id=zone-" + index + "-label type=text maxlength=8 pattern='[A-Za-z0-9 ]{1,8}' value='"
      + escapeHtml(zone.label) + "'><label for=zone-" + index + "-scheme>Colour scheme</label>"
      + "<select id=zone-" + index + "-scheme onchange=updateSchemePreview(" + index + ")>"
      + schemeOptions(zone) + "</select><div class=scheme-preview id=zone-" + index
      + "-scheme-preview aria-hidden=true>12:34</div>"
      + "<label for=zone-" + index + "-use-digits>Time display</label>"
      + "<select id=zone-" + index + "-use-digits>"
      + options([[0, "Words"], [1, "Digits"]], zone.useDigits ? 1 : 0) + "</select></div>";
  }).join("");
  return "<section class=card><h2>Phone appearance</h2>"
    + "<p class=muted>This changes this phone page only, not the watch colours.</p>"
    + "<p class=muted>Use Save settings below to keep this choice.</p>"
    + "<label for=appearance>Mode</label><select id=appearance onchange=applyAppearance(this.value)>"
    + options([["auto", "Auto — follow phone"], ["light", "Light — black on white"], ["dark", "Dark — white on black"]], appearance)
    + "</select></section><section class=card><h2>Watch settings</h2>"
    + "<p class=muted>Saved settings transfer to watch, then refresh this report.</p>"
    + "<p class=muted>Words and reminder times follow the watch's 12/24-hour system setting. Digits always use 24-hour time.</p>"
    + "<fieldset><legend>Reminders</legend>" + reminderRows
    + "<button type=button onclick=addRow('slot')>+ Add reminder</button></fieldset>"
    + "<fieldset><legend>Timezones and colour schemes</legend>"
    + "<p class=muted>Home is default. Up/Down cycles only displayed timezone labels.</p>"
    + zoneRows + "<button type=button onclick=addRow('zone')>+ Add timezone</button>"
    + "<p class=muted>Phone refreshes daylight-saving data whenever bridge connects. "
    + "Watch stores next transitions for offline use.</p></fieldset>"
    + "<fieldset><legend>Text position</legend><label for=horizontal>Horizontal</label>"
    + "<select id=horizontal>" + options([[0, "Left"], [1, "Center"], [2, "Right"]], display.horizontal) + "</select>"
    + "<label for=vertical>Vertical</label><select id=vertical>"
    + options([[0, "Top"], [1, "Middle"], [2, "Bottom"]], display.vertical) + "</select></fieldset>"
    + "<fieldset><legend>Watchface</legend>"
    + "<p class=muted>Digits show the hour (0–23) above the minutes without leading zeroes. At :00, only the hour appears, centred on the screen.</p>"
    + "<label for=font-size>Font size</label>"
    + "<select id=font-size>" + options([[0, "Small"], [1, "Medium"], [2, "Large"]], display.fontSize) + "</select>"
    + "</fieldset>"
    + "<button class=save onclick=saveSettings()>Save settings</button></section>";
}

/**
 * Builds the complete report and settings page.
 * @param {Object} state - The phone state from storage.
 * @return {string} The HTML document.
 */
exports.buildReportPage = function buildReportPage(state) {
  var appearance = APPEARANCES.indexOf(state.appearance) >= 0
    ? state.appearance
    : "auto";
  var now = Date.now();
  var zones = normaliseZones(state.settings);
  var timeZones = timezone.supportedTimeZones();
  zones.forEach(function (zone) {
    if (timeZones.indexOf(zone.timeZone) === -1) timeZones.unshift(zone.timeZone);
  });
  var reportEvents = expectedEvents(state.events, zones[0].timeZone);
  var todayKey = history.homeTodayKey(zones[0].timeZone, now);
  function eventsWithinHomeDays(dayCount) {
    return reportEvents.filter(function (event) {
      return rules.withinHomeDays(event.localDay, todayKey, dayCount);
    });
  }
  var thirtyDayEvents = eventsWithinHomeDays(30);
  var sevenDayEvents = eventsWithinHomeDays(7);
  var todayEvents = reportEvents.filter(function (event) {
    return event.localDay === todayKey;
  });

  var lastSync = state.lastSyncAt
    ? new Date(state.lastSyncAt).toLocaleString()
    : "Never";
  var stale = !state.lastSyncAt || now - state.lastSyncAt > 24 * 60 * 60 * 1000;
  var warning = "";
  if (stale) {
    warning += "<p class=warning>Report may be stale. Open Number Watch on watch to sync.</p>";
  }
  if (state.droppedEvents > 0) {
    warning += "<p class=warning>Watch reports " + escapeHtml(state.droppedEvents)
      + " older event(s) dropped after watch history overflow.</p>";
  }
  if (state.warning) {
    warning += "<p class=warning>" + escapeHtml(state.warning) + "</p>";
  }

  return "<!doctype html><html lang=en data-appearance='" + escapeHtml(appearance) + "'><head><meta charset=utf-8>"
    + "<meta name=viewport content='width=device-width,initial-scale=1'>"
    + "<title>Pill Reminder report</title><style>"
    + ":root{color-scheme:light;--page:#fff;--text:#000;--muted:#4d5968;--sync:#34445a;--card:#fff;--border:#c9d2dd;--row:#dfe5ec;--field:#fff;--field-text:#000;--close:#dce8f4;--close-text:#172033}"
    + "html[data-appearance=dark]{color-scheme:dark;--page:#000;--text:#fff;--muted:#c4ccd6;--sync:#d4dbe4;--card:#111;--border:#4d5661;--row:#363d46;--field:#1c1c1e;--field-text:#fff;--close:#30363d;--close-text:#fff}"
    + "@media(prefers-color-scheme:dark){html[data-appearance=auto]{color-scheme:dark;--page:#000;--text:#fff;--muted:#c4ccd6;--sync:#d4dbe4;--card:#111;--border:#4d5661;--row:#363d46;--field:#1c1c1e;--field-text:#fff;--close:#30363d;--close-text:#fff}}"
    + "body{margin:0;background:var(--page);color:var(--text);font:16px -apple-system,BlinkMacSystemFont,sans-serif}"
    + "main{max-width:680px;margin:auto;padding:18px}h1{font-size:28px;margin:0 0 4px}"
    + "h2{font-size:19px;margin:0 0 10px}.muted{color:var(--muted)}.sync{margin-top:0;color:var(--sync)}"
    + ".card,details{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:15px;margin:12px 0}"
    + ".percentage{font-size:34px;font-weight:700;color:#1e6b91}.warning{background:#fff3cd;color:#3d3100;border-radius:8px;padding:10px}"
    + "table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 4px;border-bottom:1px solid var(--row);vertical-align:top}"
    + "summary{cursor:pointer}.empty{padding:15px;background:var(--card);border-radius:12px}"
    + "fieldset{border:0;padding:0;margin:18px 0}legend{font-weight:700;margin-bottom:8px}"
    + "label{display:block;font-weight:600;margin:10px 0 5px}select,input[type=time],input[type=text]{box-sizing:border-box;width:100%;font-size:17px;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--field);color:var(--field-text)}"
    + ".reminder{display:grid;grid-template-columns:1fr 1.2fr;gap:4px 12px;align-items:end;margin:10px 0}.reminder label{margin:0}.toggle{font-weight:400}input[type=checkbox]{width:auto}.timezone{border-top:1px solid var(--row);padding-top:10px;margin-top:12px}.timezone h3{margin:0}[hidden]{display:none!important}.taken-zone{min-width:180px}.scheme-preview{margin-top:8px;padding:14px;border:1px solid var(--border);border-radius:8px;text-align:center;font-size:26px;font-weight:700}"
    + "button{width:100%;padding:13px;margin:8px 0;border:0;border-radius:10px;font-size:17px;font-weight:600}"
    + ".save{background:#1e6b91;color:#fff}.danger{background:#b42318;color:#fff}.close{background:var(--close);color:var(--close-text)}"
    + "</style></head><body><main><h1>Pill Reminder</h1>"
    + "<p class=sync>Last synced: " + escapeHtml(lastSync) + "</p>"
    + warning
    + summaryCard("Today", countOutcomes(todayEvents))
    + summaryCard("Last 7 days", countOutcomes(sevenDayEvents))
    + summaryCard("Last 30 days", countOutcomes(thirtyDayEvents))
    + settingsSection(state.settings, appearance, timeZones)
    + "<section><h2>Taken list</h2>" + dailyDetails(thirtyDayEvents, zones)
    + "<button type=button onclick=saveTakenZones()>Save taken timezones</button></section>"
    + "<p class=muted>Taken means self-reported. Not taken means no Taken response; it does not prove a missed dose. "
    + "This report is not a medical record.</p>"
    + "<section class=card><h2>Report history</h2>"
    + "<p class=muted>Choose how much recent history to keep. Days are Home calendar days, "
    + "matching the summary cards above. Save exports the records that will be removed.</p>"
    + "<label for=history-retention>Keep records</label><select id=history-retention>"
    + "<option value=7>Last 7 days</option><option value=30>Last 30 days</option>"
    + "<option value=all>Nothing — clear all</option></select>"
    + "<button type=button onclick=saveClearedRecords()>Save records to file</button>"
    + "<button class=danger onclick=clearHistory()>Clear older records</button></section>"
    + "<button class=close onclick=closeReport()>Close</button>"
    + "<script>" + pageScript.buildPageScript({
      historyEvents: state.events,
      timeZones: timeZones,
      homeTodayKey: todayKey,
    })
    + "</script>"
    + "</main></body></html>";
};
