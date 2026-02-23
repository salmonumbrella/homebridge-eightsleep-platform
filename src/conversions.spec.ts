import assert from "node:assert/strict";
import test from "node:test";

import { levelToTemp, tempToLevel, clampTemp, RAW_TO_CELSIUS } from "./platformAccessory";

// --- levelToTemp ---

test("levelToTemp: exact table entries map correctly", () => {
  for (const [level, expectedTemp] of RAW_TO_CELSIUS) {
    assert.equal(levelToTemp(level), expectedTemp, `level ${level} -> ${expectedTemp}`);
  }
});

test("levelToTemp: boundary values", () => {
  assert.equal(levelToTemp(-100), 13, "min level");
  assert.equal(levelToTemp(0), 27, "neutral level");
  assert.equal(levelToTemp(100), 44, "max level");
});

test("levelToTemp: values between table entries snap to nearest", () => {
  // -55 is between -58 (20°C) and -50 (21°C), closer to -58
  assert.equal(levelToTemp(-55), 20);
  // 5 is between 0 (27°C) and 6 (28°C), closer to 6 -> 28°C
  assert.equal(levelToTemp(5), 28);
});

test("levelToTemp: out-of-range values clamp to extremes", () => {
  assert.equal(levelToTemp(-200), 13, "far below min");
  assert.equal(levelToTemp(200), 44, "far above max");
});

// --- tempToLevel ---

test("tempToLevel: exact table entries reverse correctly", () => {
  for (const [expectedLevel, temp] of RAW_TO_CELSIUS) {
    assert.equal(tempToLevel(temp), expectedLevel, `temp ${temp} -> level ${expectedLevel}`);
  }
});

test("tempToLevel: boundary values", () => {
  assert.equal(tempToLevel(13), -100, "min temp");
  assert.equal(tempToLevel(27), 0, "neutral temp");
  assert.equal(tempToLevel(44), 100, "max temp");
});

test("tempToLevel: values between entries snap to nearest", () => {
  assert.equal(tempToLevel(20.4), -58);
  assert.equal(tempToLevel(20.6), -50);
});

// --- clampTemp ---

test("clampTemp: clamps to range", () => {
  assert.equal(clampTemp(10, 13, 44), 13, "below min");
  assert.equal(clampTemp(50, 13, 44), 44, "above max");
  assert.equal(clampTemp(27, 13, 44), 27, "within range");
});

// --- Round-trip ---

test("levelToTemp -> tempToLevel round-trips for all table entries", () => {
  for (const [level] of RAW_TO_CELSIUS) {
    const temp = levelToTemp(level);
    const roundTripped = tempToLevel(temp);
    assert.equal(roundTripped, level, `level ${level} -> temp ${temp} -> level ${roundTripped}`);
  }
});
