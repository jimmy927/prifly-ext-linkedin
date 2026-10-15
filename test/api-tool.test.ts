import { expect, test } from "bun:test";
import { apiRecipe, apiUrl } from "../api-tool";
import { extRig } from "./ext-rig";

test("apiUrl reaches only /voyager/api/ and /flagship-web/ on www.linkedin.com", () => {
  expect(apiUrl("/voyager/api/me", undefined)).toEqual({
    ok: true,
    url: "https://www.linkedin.com/voyager/api/me",
  });
  expect(apiUrl("https://www.linkedin.com/flagship-web/x", { a: "b c" })).toEqual({
    ok: true,
    url: "https://www.linkedin.com/flagship-web/x?a=b%20c",
  });
  for (const bad of [
    "/feed/",
    "/voyager/api/../../uas/login",
    "/voyager/api/%2e%2e/%2e%2e/uas/login",
    "https://evil.example.com/voyager/api/me",
    "//evil.example.com/voyager/api/me",
    "https://www.linkedin.com.evil.example/voyager/api/me",
  ]) {
    expect(apiUrl(bad, undefined)).toMatchObject({ ok: false });
  }
});

test("rest.li variables written in the path keep their parentheses", () => {
  const made = apiRecipe({
    path: "/voyager/api/graphql?variables=(start:0,count:3)&queryId=voyagerFeedDashMainFeed.abc",
  });
  expect(made).toMatchObject({
    ok: true,
    recipe: {
      method: "GET",
      url: "https://www.linkedin.com/voyager/api/graphql?variables=(start:0,count:3)&queryId=voyagerFeedDashMainFeed.abc",
      headers: { accept: "application/vnd.linkedin.normalized+json+2.1" },
    },
  });
});

test("apiRecipe: the preset by path and method, given headers on top, a JSON body", () => {
  const made = apiRecipe({
    method: "post",
    path: "/voyager/api/x",
    body: { a: 1 },
    headers: { "x-li-page-instance": "p" },
  });
  if (!made.ok) throw new Error(made.message);
  expect(made.recipe.method).toBe("POST");
  expect(made.recipe.body).toBe('{"a":1}');
  expect(made.recipe.headers).toMatchObject({
    "Content-Type": "application/json",
    "x-li-page-instance": "p",
  });
  const rsc = apiRecipe({ method: "POST", path: "/flagship-web/y", body: "raw" });
  expect(rsc).toMatchObject({
    ok: true,
    recipe: { headers: { Accept: "text/x-rsc" }, body: "raw" },
  });
  expect(apiRecipe({ method: "TRACE", path: "/voyager/api/x" })).toMatchObject({ ok: false });
});

test("a csrf-token given by the session is replaced by the one from the cookie", async () => {
  const r = extRig();
  await r.tool("linkedin_api", { path: "/voyager/api/me", headers: { "CSRF-Token": "forged" } });
  const sent = r.helper.fetches.find((f) => f.request.url.endsWith("/voyager/api/me"));
  expect(sent?.request.headers).toEqual({
    accept: "application/vnd.linkedin.normalized+json+2.1",
    "x-restli-protocol-version": "2.0.0",
    "x-li-lang": "en_US",
    "csrf-token": "ajax:7000000000000001",
  });
  expect(sent?.request.origin).toBe("https://www.linkedin.com");
  expect(sent?.request.referer).toBe("https://www.linkedin.com/");
});

test("a write through linkedin_api says in one sentence what it does; the exact request is in details and counts against the day", async () => {
  const r = extRig();
  await r.tool("linkedin_api", { method: "DELETE", path: "/voyager/api/thing/1" });
  expect(r.fake.confirms[0]?.summary).toBe("Send a DELETE to LinkedIn's /thing/1 on your account.");
  expect(r.fake.confirms[0]?.content).toBe("Deletes whatever that address names on your account.");
  expect(r.fake.confirms[0]?.details).toStartWith(
    "DELETE https://www.linkedin.com/voyager/api/thing/1\n",
  );
  expect(r.ctx.store.read("ledger").counts.write).toBe(1);
});

test("a JSON body is described by its fields in content and pretty-printed only in details", async () => {
  const r = extRig();
  await r.tool("linkedin_api", {
    method: "POST",
    path: "/voyager/api/thing",
    body: { title: "Hi", count: 2 },
  });
  const [card] = r.fake.confirms;
  expect(card?.content).toBe("Sends data with these fields: title, count.");
  expect(card?.details).toEndWith('{\n  "title": "Hi",\n  "count": 2\n}');
  expect(`${card?.summary}${card?.content}`).not.toMatch(/[{}"]/);
});
