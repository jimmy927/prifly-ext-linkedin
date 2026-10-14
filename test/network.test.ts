/**
 * The network reads: invented flagship-web (RSC) streams in the shapes ODI's
 * extractors read (`extractors/connection.py`, `invitation.py`,
 * `rsc_connection_parser.py`) and a trimmed live `connectionsSummary`, with
 * no real person in them.
 */

import { expect, test } from "bun:test";
import { parseConnectionsSummary } from "../network";
import { parseConnections, parseInvitations, rscValues } from "../rsc";
import { extRig } from "./ext-rig";
import { DEFAULT_ROUTES, includes } from "./fake-helper";

const line = (id: string, value: unknown) => `${id}:${JSON.stringify(value)}`;

const MIXED_STREAM = [
  '1:I["(app)/page",["chunk"],"default"]',
  "2:T12,not json at all",
  line("3", { states: [{ key: { value: "somethingElse" } }] }),
].join("\n");

/** The connectionsSummary answer, trimmed from the live one of 2026-10-14 (its facets are all null). */
const CONNECTIONS_SUMMARY = {
  data: {
    numConnections: 812,
    industryFacets: null,
    $type: "com.linkedin.voyager.relationships.shared.connection.ConnectionsSummary",
    entityUrn: "urn:li:fs_relConnectionsSummary:ACoAAFakeReader",
  },
  included: [],
};

const CONNECTIONS_STREAM = [
  line("0", [
    {
      requestedArguments: {
        payload: { vanityName: "maja-berg-demo", firstName: "Maja", lastName: "Berg" },
      },
    },
    { children: ["Product designer at Fjord Works, Malmö", "Connected on October 3, 2026"] },
    {
      requestedArguments: { payload: { disconnectVanityName: "oskar-falk-demo" } },
    },
    { a11yText: "Oskar Falk’s profile picture" },
    { children: ["Backend engineer | Kestrel Labs, Stockholm", "Connected on September 1, 2026"] },
    { url: "https://www.linkedin.com/in/oskar-falk-demo/", children: ["Message"] },
  ]),
].join("\n");

const INVITATIONS_STREAM = [
  line("5", {
    button: {
      requestedArguments: {
        payload: {
          inviteeActionType: "InviteeActionType_ACCEPT",
          invitationUrn: { invitationId: "7000000000000000011" },
          profileUrn: { profileId: "ACoAAFakeInviter1" },
          firstName: "Noor",
          lastName: "Haddad",
          validationToken: "secret",
        },
      },
    },
  }),
  line("6", {
    payload: {
      inviteeActionType: "InviteeActionType_IGNORE",
      invitationUrn: { invitationId: "7000000000000000011" },
    },
  }),
].join("\n");

test("rscValues reads every JSON line, component lines included, and skips text chunks", () => {
  expect(rscValues(MIXED_STREAM)).toHaveLength(2);
});

test("the connection count is the connectionsSummary's numConnections", () => {
  expect(parseConnectionsSummary(CONNECTIONS_SUMMARY)).toBe(812);
  expect(parseConnectionsSummary({ numConnections: 9 })).toBe(9);
  expect(parseConnectionsSummary({ data: { numConnections: null } })).toBeNull();
  expect(parseConnectionsSummary(null)).toBeNull();
});

test("connections: names from payloads or the picture label, headlines and dates by order", () => {
  expect(parseConnections(CONNECTIONS_STREAM)).toEqual([
    {
      name: "Maja Berg",
      vanity: "maja-berg-demo",
      headline: "Product designer at Fjord Works, Malmö",
      connectedOn: "October 3, 2026",
    },
    {
      name: "Oskar Falk",
      vanity: "oskar-falk-demo",
      headline: "Backend engineer | Kestrel Labs, Stockholm",
      connectedOn: "September 1, 2026",
    },
  ]);
});

test("invitations: one per invitation id, from the accept payload", () => {
  expect(parseInvitations(INVITATIONS_STREAM)).toEqual([
    { invitationId: "7000000000000000011", profileId: "ACoAAFakeInviter1", name: "Noor Haddad" },
  ]);
});

test("the network tools read their calls and keep the count for the status line", async () => {
  const r = extRig({
    routes: [
      { when: includes("relationships/connectionsSummary"), reply: { body: CONNECTIONS_SUMMARY } },
      { when: includes("connectionsList"), reply: { body: CONNECTIONS_STREAM } },
      { when: includes("invitation-manager/received"), reply: { body: INVITATIONS_STREAM } },
      ...DEFAULT_ROUTES,
    ],
  });
  expect(await r.tool("linkedin_connection_count")).toBe("You have 812 connections on LinkedIn.");
  expect(r.ctx.store.read("status").connections).toBe(812);
  const list = await r.tool("linkedin_connections", { start: 10 });
  expect(list.split("\n")).toEqual([
    "Connections from 10:",
    "11. Maja Berg — Product designer at Fjord Works, Malmö — connected October 3, 2026 — https://www.linkedin.com/in/maja-berg-demo/",
    "12. Oskar Falk — Backend engineer | Kestrel Labs, Stockholm — connected September 1, 2026 — https://www.linkedin.com/in/oskar-falk-demo/",
    "Next page: start=20.",
  ]);
  const page = r.helper.fetches.find((f) => f.request.url.includes("connectionsList"));
  expect(JSON.parse(page?.request.body ?? "{}").clientArguments.payload.startIndex).toBe(10);
  expect(await r.tool("linkedin_invitations")).toBe(
    "1 invitation waiting:\n- Noor Haddad — profile id ACoAAFakeInviter1",
  );
  expect(r.fake.confirms).toHaveLength(0);
});
