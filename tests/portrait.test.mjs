import { strict as assert } from "node:assert";
import { test } from "node:test";
import { portraitLayout } from "../client/portrait-layout.ts";

test("the square preset keeps the original eye spacing and body center", () => {
  const { body, left, right, height } = portraitLayout("square", 100);
  assert.equal(body.top + body.height / 2, .5);
  assert.deepEqual([left.width, right.width, height], [13, 13, 21]);
  assert.equal(left.x, 36.5);
  assert.equal(right.x, 58.5);
});

test("the stone and pudding keep asymmetric eyes even at small sizes", () => {
  const stone = portraitLayout("riverStone", 20);
  assert.equal(stone.left.width, 2);
  assert.equal(stone.right.width, 2.6);
  const pudding = portraitLayout("pudding", 100);
  assert.equal(pudding.left.width, 19);
  assert.equal(pudding.right.width, 23);
  assert.equal(pudding.right.x + pudding.right.width, 72.5);
});
