import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8 } from "fflate";
import { canonicalDocumentSchema, convert } from "../../src/index.ts";
import { validate } from "../support/json-schema.ts";

const invite = [
  "BEGIN:VCALENDAR",
  "METHOD:REQUEST",
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Paris",
  "BEGIN:STANDARD",
  "DTSTART:19701025T030000",
  "END:STANDARD",
  "END:VTIMEZONE",
  "BEGIN:VEVENT",
  "SUMMARY:Budget\\, second",
  "  review",
  "DTSTART;TZID=Europe/Paris:20260314T093000",
  "DTEND;TZID=Europe/Paris:20260314T103000",
  "RRULE:FREQ=WEEKLY;COUNT=4",
  "LOCATION:Room 4",
  'ORGANIZER;CN="Ng: Ada":mailto:ada@example.com',
  "ATTENDEE;PARTSTAT=ACCEPTED:MAILTO:bob@example.com",
  "DESCRIPTION:Bring figures.\\nSee https://example.com/a_b.\\n\\nThanks",
  "BEGIN:VALARM",
  "DESCRIPTION:Reminder",
  "END:VALARM",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "SUMMARY:Holiday",
  "DTSTART;VALUE=DATE:20260401",
  "DTEND;VALUE=DATE:20260402",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const markdown = `## Budget, second review

- When: 2026-03-14 09:30 Europe/Paris to 2026-03-14 10:30 Europe/Paris
- Repeats: FREQ=WEEKLY;COUNT=4
- Where: Room 4
- Organizer: Ng: Ada <ada@example.com>
- Attendees: bob@example.com

Bring figures.
See <https://example.com/a_b>.

Thanks

## Holiday

- When: 2026-04-01 to before 2026-04-02
`;

test("a calendar file has a section for each event", async () => {
  const doc = await convert(strToU8(invite), { name: "invite.ics" });
  assert.equal(doc.markdown.replace(/\\([<@])/g, "$1"), markdown);
  assert.deepEqual(doc.metadata, {
    mediaType: "text/calendar",
    properties: { entryCount: 2, method: "REQUEST" },
  });
  assert.deepEqual(
    doc.anchors.map((a) => "section" in a && a.section),
    ["Budget, second review", "Holiday"],
  );
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(doc))), []);
});

test("the calendar part of an invitation email becomes a child", async () => {
  const eml = [
    "From: ada@example.com",
    "Subject: Invitation",
    "Date: Sat, 14 Mar 2026 09:00:00 +0000",
    'Content-Type: multipart/alternative; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "Please come.",
    "--b",
    "Content-Type: text/calendar; method=REQUEST; charset=utf-8",
    "",
    invite,
    "--b--",
    "",
  ].join("\r\n");
  const doc = await convert(strToU8(eml), { name: "a.eml" });
  assert.match(doc.markdown, /^Please come\./);
  assert.equal(doc.children?.[0]?.metadata.mediaType, "text/calendar");
  assert.match(doc.children?.[0]?.markdown ?? "", /^## Budget, second review/);
  assert.deepEqual(doc.warnings, []);
});
