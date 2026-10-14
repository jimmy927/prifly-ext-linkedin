import { expect, test } from "bun:test";
import {
  parseConversations,
  parseMe,
  parseMessages,
  parsePeople,
  parseProfile,
  parseSent,
} from "../extract";
import conversationList from "./replies/conversation-list.json";
import me from "./replies/me.json";
import messages from "./replies/messages-by-conversation.json";
import profile from "./replies/profile.json";
import search from "./replies/search.json";

const MAILBOX = "urn:li:fsd_profile:ACoAAFakeProfile0001AAAAAAAAAAAAAAAAAAA";

test("conversations: the recorded inbox page, newest first", () => {
  const { conversations, nextCursor } = parseConversations(conversationList);
  expect(conversations).toHaveLength(20);
  expect(nextCursor).toBeNull();
  const times = conversations.map((each) => each.lastAt);
  expect(times).toEqual([...times].sort((a, b) => b - a));
  expect(conversations[0]).toEqual({
    urn: `urn:li:msg_conversation:(${MAILBOX},2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA)`,
    threadId: "2-FakeBlob0001AAAAAAAAAAAAAAAAAAAAAAAA",
    people: [
      {
        name: "Sofia Okafor 0017",
        headline: expect.any(String),
        vanity: "ACoAAFakeProfile0020AAAAAAAAAAAAAAAAAAA",
        urn: "urn:li:fsd_profile:ACoAAFakeProfile0020AAAAAAAAAAAAAAAAAAA",
      },
    ],
    unread: 0,
    lastAt: 1764067811881,
    lastFromMe: true,
    snippet: "That sounds good to me.",
    inmail: false,
  });
});

test("conversations: the signed-in member is not among the people", () => {
  const { conversations } = parseConversations(conversationList);
  for (const conversation of conversations) {
    expect(conversation.people.length).toBeGreaterThan(0);
    expect(conversation.people.map((person) => person.urn)).not.toContain(MAILBOX);
  }
});

test("conversations: who spoke last and InMail come out right", () => {
  const { conversations } = parseConversations(conversationList);
  expect(conversations.map((each) => each.lastFromMe).slice(0, 8)).toEqual([
    true,
    false,
    false,
    true,
    true,
    false,
    true,
    true,
  ]);
  expect(conversations.filter((each) => each.inmail).map((each) => each.threadId)).toEqual([
    "2-FakeBlob0002AAAAAAAAAAAAAAAAAAAAAAAA",
    "2-FakeBlob0005AAAAAAAAAAAAAAAAAAAAAAAA",
    "2-FakeBlob0007AAAAAAAAAAAAAAAAAAAAAAAA",
    "2-FakeBlob0008AAAAAAAAAAAAAAAAAAAAAAAA",
  ]);
});

test("conversations: unread comes from unreadCount, else from read: false", () => {
  const edited = structuredClone(conversationList);
  const entities = edited.included.filter(
    (each) => each.$type === "com.linkedin.messenger.Conversation",
  );
  const [first, second, third] = entities as unknown as Record<string, unknown>[];
  if (first === undefined || second === undefined || third === undefined)
    throw new Error("fixture changed");
  first["unreadCount"] = 3;
  delete second["unreadCount"];
  second["read"] = false;
  delete third["unreadCount"];
  delete third["read"];
  const unread = new Map(
    parseConversations(edited).conversations.map((each) => [each.urn, each.unread]),
  );
  expect(unread.get(String(first["entityUrn"]))).toBe(3);
  expect(unread.get(String(second["entityUrn"]))).toBe(1);
  expect(unread.get(String(third["entityUrn"]))).toBe(0);
});

test("messages: the recorded page (inline entities), oldest first, with who is me", () => {
  const { messages: page, prevCursor } = parseMessages(messages);
  expect(prevCursor).toBe("FakeCursor0001");
  expect(page).toHaveLength(20);
  expect(page.map((each) => each.at)).toEqual(page.map((each) => each.at).sort((a, b) => a - b));
  expect(page.slice(0, 4)).toEqual([
    { from: "Sofia Lindqvist", fromMe: false, at: 1735832851646, text: "" },
    {
      from: "Sofia Lindqvist",
      fromMe: false,
      at: 1736321396959,
      text: "Are you free for a short call next week?",
    },
    { from: "Elias Lindqvist", fromMe: true, at: 1736324937358, text: "That sounds good to me." },
    { from: "Sofia Lindqvist", fromMe: false, at: 1736363433733, text: "" },
  ]);
});

test("messages: a given mailbox decides who is me", () => {
  const other = "urn:li:fsd_profile:ACoAAFakeProfile0001AAAAAAAAAAAAAAAAAAA";
  const { messages: page } = parseMessages(messages, other);
  expect(page.filter((each) => each.fromMe)).toHaveLength(
    page.filter((each) => each.from === "Sofia Lindqvist").length,
  );
});

test("messages: the newer shape, *elements into included[]", () => {
  const included = conversationList.included.filter(
    (each) => each.$type === "com.linkedin.messenger.Message",
  );
  const body = {
    data: {
      data: {
        messengerMessagesBySyncToken: {
          "*elements": included.map((each) => each.entityUrn),
          metadata: { prevCursor: "FakeCursorX" },
        },
      },
    },
    included: conversationList.included,
  };
  const parsed = parseMessages(body, MAILBOX);
  expect(parsed.messages).toHaveLength(20);
  expect(parsed.prevCursor).toBe("FakeCursorX");
  expect(parsed.messages.every((each) => each.from !== "")).toBe(true);
});

test("unknown types and strange replies are skipped, never thrown", () => {
  const odd = {
    ...conversationList,
    included: [
      ...conversationList.included,
      { $type: "com.linkedin.Weird", entityUrn: "x" },
      { entityUrn: "y" },
      7,
      null,
    ],
  };
  expect(parseConversations(odd).conversations).toHaveLength(20);
  for (const strange of [
    null,
    undefined,
    "text",
    3,
    [],
    {},
    { data: 1 },
    { data: { data: { q: { elements: [1, "a", null] } } } },
  ]) {
    expect(parseConversations(strange).conversations).toEqual([]);
    expect(parseMessages(strange).messages).toEqual([]);
    expect(parsePeople(strange)).toEqual([]);
    expect(parseProfile(strange)).toBeNull();
    expect(parseMe(strange)).toBeNull();
  }
});

test("me: the normalized reply and the plain one", () => {
  const expected = {
    name: "Sofia Lindqvist",
    headline: "Product designer at Fjord Works",
    vanity: "sofia-lindqvist-demo",
    profileUrn: MAILBOX,
    mailboxUrn: MAILBOX,
  };
  expect(parseMe(me)).toEqual(expected);
  expect(
    parseMe({
      miniProfile: {
        entityUrn: "urn:li:fs_miniProfile:ACoAAFakeProfile0001AAAAAAAAAAAAAAAAAAA",
        firstName: "Sofia",
        lastName: "Lindqvist",
        occupation: "Product designer at Fjord Works",
        publicIdentifier: "sofia-lindqvist-demo",
      },
    }),
  ).toEqual(expected);
});

test("people search: profiles only, companies and unknown types skipped", () => {
  expect(parsePeople(search)).toEqual([
    {
      name: "Elin Sjöberg",
      headline: "Staff engineer at Kestrel Labs",
      location: "Gothenburg, Sweden",
      vanity: "elin-sjoberg-demo",
      urn: "urn:li:fsd_profile:ACoAAFakeSearch0001AAAAAAAAAAAAAAAAAAA",
      url: "https://www.linkedin.com/in/elin-sjoberg-demo/",
    },
    {
      name: "Mikael Dahl",
      headline: "Engineering manager | Tallbo",
      location: "Malmö, Sweden",
      vanity: "mikael-dahl-demo",
      urn: "urn:li:fsd_profile:ACoAAFakeSearch0002AAAAAAAAAAAAAAAAAAA",
      url: "https://www.linkedin.com/in/mikael-dahl-demo/",
    },
    {
      name: "Hanna Wiik",
      headline: "Backend engineer",
      location: "",
      vanity: "hanna-wiik-demo",
      urn: "urn:li:fsd_profile:ACoAAFakeSearch0003AAAAAAAAAAAAAAAAAAA",
      url: "https://www.linkedin.com/in/hanna-wiik-demo/",
    },
  ]);
});

test("profile: the main card from GraphQL", () => {
  expect(parseProfile(profile)).toEqual({
    vanity: "elin-sjoberg-demo",
    urn: "urn:li:fsd_profile:ACoAAFakeSearch0001AAAAAAAAAAAAAAAAAAA",
    name: "Elin Sjöberg",
    headline: "Staff engineer at Kestrel Labs",
    location: "Gothenburg, Sweden",
    about: "I build backend systems and mentor engineers. This text is invented.",
    experience: ["Staff engineer, Kestrel Labs"],
    education: ["Chalmers University of Technology, MSc"],
    contact: { email: "", phones: [], websites: [] },
  });
});

test("profile: contact info from the profile that carries it, as ODI's contactinfo.py reads it", () => {
  const P = "com.linkedin.voyager.dash.identity.profile.Profile";
  const body = {
    included: [
      { $type: P, publicIdentifier: "me-myself", firstName: "Me", lastName: "Myself" },
      {
        $type: P,
        entityUrn: "urn:li:fsd_profile:ACoAAFakeTarget",
        publicIdentifier: "noor-haddad-demo",
        firstName: "Noor",
        lastName: "Haddad",
        emailAddress: { emailAddress: "noor@example.com" },
        phoneNumbers: [{ phoneNumber: { number: "+46 70 000 00 00" } }, { phoneNumber: {} }],
        websites: [{ url: "https://example.com/noor" }],
      },
    ],
  };
  const card = parseProfile(body);
  expect(card?.name).toBe("Noor Haddad");
  expect(card?.contact).toEqual({
    email: "noor@example.com",
    phones: ["+46 70 000 00 00"],
    websites: ["https://example.com/noor"],
  });
  // The asked-for vanity wins over the one with contact fields.
  expect(parseProfile(body, "me-myself")?.name).toBe("Me Myself");
});

test("a send reply names the new message", () => {
  expect(parseSent({ value: { backendUrn: "urn:li:messagingMessage:2-x" } })).toBe(
    "urn:li:messagingMessage:2-x",
  );
  expect(parseSent("nothing")).toBe("");
});
