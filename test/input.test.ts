import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { testProblem } from "../src/new-test.ts";
import { parsePullRequestUrl } from "../src/pull-request.ts";
import { hidePersonalDetails } from "../src/test-writer.ts";

test("a pull request link can point to any of its pages", () => {
  for (const end of ["", "/", "/files", "?w=1", "#discussion"]) {
    assert.deepEqual(parsePullRequestUrl(`https://github.com/owner/my.shop/pull/12${end}`), { repository: "owner/my.shop", number: 12 });
  }
});

test("any other link is refused", () => {
  for (const url of ["", "owner/shop#12", "http://github.com/owner/shop/pull/12", "https://github.com.evil.example/owner/shop/pull/12", "https://github.com/owner/shop/issues/12", "https://github.com/owner/shop/pull/0"]) {
    assert.throws(() => parsePullRequestUrl(url), url);
  }
});

test("a C# test name can not add anything to the dotnet command", () => {
  assert.equal(testProblem({ className: "MergeTrustCart", testName: "Total_is_right", code: "" }), undefined);
  assert.notEqual(testProblem({ className: "MergeTrustCart", testName: "Total|FullyQualifiedName~Other", code: "" }), undefined);
  assert.notEqual(testProblem({ className: "A B", testName: "Total", code: "" }), undefined);
});

test("the home folder and the temporary folder are hidden from the AI", () => {
  const checkout = join(homedir(), "temp", "mergetrust-1", "base", "repo");
  const text = hidePersonalDetails(`${join(checkout, "Cart.cs")}(3,1): error\n${join(homedir(), "other.txt")}`, [checkout]);
  assert.ok(!text.includes(homedir()), text);
  assert.match(text, /^\.[\\/]Cart\.cs\(3,1\): error/);
});
