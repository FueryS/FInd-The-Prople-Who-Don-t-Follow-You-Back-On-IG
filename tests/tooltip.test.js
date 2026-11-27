"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { createTooltipController } = require("../extension/lib/tooltip.js");

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();

  function schedule(fn, delay) {
    const id = nextId++;
    timers.set(id, { id, runAt: now + delay, fn });
    return id;
  }

  function cancel(id) {
    timers.delete(id);
  }

  function advanceBy(ms) {
    const target = now + ms;
    while (true) {
      let earliest = null;
      for (const timer of timers.values()) {
        if (timer.runAt <= target && (!earliest || timer.runAt < earliest.runAt)) {
          earliest = timer;
        }
      }
      if (!earliest) {
        break;
      }
      timers.delete(earliest.id);
      now = earliest.runAt;
      earliest.fn();
    }
    now = target;
  }

  return { schedule, cancel, advanceBy };
}

describe("createTooltipController", () => {
  it("waits 0.8s on initial hover before showing tooltip", () => {
    const clock = createFakeClock();
    const events = [];
    const ctrl = createTooltipController({
      openDelayMs: 800,
      resetDelayMs: 1000,
      schedule: clock.schedule,
      cancel: clock.cancel,
      onShow: (t) => events.push(`show:${t}`),
      onHide: () => events.push("hide"),
    });

    ctrl.enter("scanBtn");
    clock.advanceBy(799);
    assert.deepEqual(events, []);
    assert.equal(ctrl.getState().isPrimed, false);

    clock.advanceBy(1);
    assert.deepEqual(events, ["show:scanBtn"]);
    assert.equal(ctrl.getState().isPrimed, true);
  });

  it("switches instantly to another feature without restarting the 0.8s counter", () => {
    const clock = createFakeClock();
    const events = [];
    const ctrl = createTooltipController({
      openDelayMs: 800,
      resetDelayMs: 1000,
      schedule: clock.schedule,
      cancel: clock.cancel,
      onShow: (t) => events.push(`show:${t}`),
      onHide: () => events.push("hide"),
    });

    ctrl.enter("scanBtn");
    clock.advanceBy(800);
    assert.deepEqual(events, ["show:scanBtn"]);

    // Direct move to another feature
    ctrl.enter("stopBtn");
    assert.deepEqual(events, ["show:scanBtn", "show:stopBtn"]);
    assert.equal(ctrl.getState().visibleTarget, "stopBtn");
  });

  it("keeps primed state for 1s after leaving, then resets so next hover waits 0.8s again", () => {
    const clock = createFakeClock();
    const events = [];
    const ctrl = createTooltipController({
      openDelayMs: 800,
      resetDelayMs: 1000,
      schedule: clock.schedule,
      cancel: clock.cancel,
      onShow: (t) => events.push(`show:${t}`),
      onHide: () => events.push("hide"),
    });

    ctrl.enter("scanBtn");
    clock.advanceBy(800);
    assert.deepEqual(events, ["show:scanBtn"]);

    // Leave all features -> hides immediately, starts 1s reset timer
    ctrl.leave("scanBtn");
    assert.deepEqual(events, ["show:scanBtn", "hide"]);
    clock.advanceBy(500);
    assert.equal(ctrl.getState().isPrimed, true);

    // Re-enter within 1s -> shows instantly without waiting 0.8s
    ctrl.enter("copyBtn");
    assert.deepEqual(events, ["show:scanBtn", "hide", "show:copyBtn"]);

    // Leave again and wait full 1.0s -> resets primed state
    ctrl.leave("copyBtn");
    clock.advanceBy(1000);
    assert.equal(ctrl.getState().isPrimed, false);

    // Next hover must wait 0.8s again
    ctrl.enter("exportJsonBtn");
    clock.advanceBy(799);
    assert.equal(ctrl.getState().visibleTarget, null);
    clock.advanceBy(1);
    assert.equal(ctrl.getState().visibleTarget, "exportJsonBtn");
  });

  it("cancels pending 0.8s timer if user leaves before 0.8s elapses", () => {
    const clock = createFakeClock();
    const events = [];
    const ctrl = createTooltipController({
      openDelayMs: 800,
      resetDelayMs: 1000,
      schedule: clock.schedule,
      cancel: clock.cancel,
      onShow: (t) => events.push(`show:${t}`),
      onHide: () => events.push("hide"),
    });

    ctrl.enter("scanBtn");
    clock.advanceBy(400);
    ctrl.leave("scanBtn");
    clock.advanceBy(1000);
    assert.deepEqual(events, []);
    assert.equal(ctrl.getState().isPrimed, false);
  });
});
