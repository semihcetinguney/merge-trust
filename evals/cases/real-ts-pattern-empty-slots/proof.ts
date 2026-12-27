import { isMatching, P } from "../src";

test("an empty slot is not a string", () => {
  const values = ["a", "b", "c"];
  delete values[1];

  expect(isMatching(P.array(P.string), values)).toBe(false);
});
