import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { mapWithConcurrency } from "../src/utils/map-concurrency.ts";

test("mapWithConcurrency 空输入直接返回空数组", async () => {
  const results = await mapWithConcurrency([], 4, async () => 1);
  assert.deepEqual(results, []);
});

test("mapWithConcurrency 保持输入顺序", async () => {
  const items = [5, 1, 4, 2, 3];
  const results = await mapWithConcurrency(items, 2, async (item) => {
    await delay(item);
    return item * 10;
  });
  assert.deepEqual(results, [50, 10, 40, 20, 30]);
});

test("mapWithConcurrency 并发数不超过上限", async () => {
  let active = 0;
  let maxActive = 0;
  await mapWithConcurrency(
    Array.from({ length: 12 }, (_, i) => i),
    3,
    async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(5);
      active -= 1;
    },
  );
  assert.ok(maxActive <= 3, `实际最大并发 ${maxActive} 应不超过 3`);
});

test("mapWithConcurrency 出错后不再领取新任务", async () => {
  const started: number[] = [];
  await assert.rejects(
    mapWithConcurrency([0, 1, 2, 3, 4, 5], 1, async (item) => {
      started.push(item);
      if (item === 1) {
        throw new Error("boom");
      }
      return item;
    }),
    /boom/,
  );
  assert.deepEqual(started, [0, 1]);
});
