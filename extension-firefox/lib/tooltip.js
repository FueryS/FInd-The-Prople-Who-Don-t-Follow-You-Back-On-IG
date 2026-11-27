/**
 * Stateful hover-intent tooltip controller for InstaScraper.
 *
 * Behavior:
 *  1. Hovering a feature while unprimed waits `openDelayMs` (800ms) before showing.
 *  2. Moving directly to another feature (or within `resetDelayMs` after leaving)
 *     shows the new feature's tooltip immediately without restarting the 800ms timer.
 *  3. Leaving all features hides the tooltip and starts `resetDelayMs` (1000ms);
 *     once elapsed, the primed state resets so the next hover waits 800ms again.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.InstaScraperTooltip = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function createTooltipController(options = {}) {
    const {
      openDelayMs = 800,
      resetDelayMs = 1000,
      onShow = () => {},
      onHide = () => {},
      schedule = (fn, ms) => setTimeout(fn, ms),
      cancel = (id) => clearTimeout(id),
    } = options;

    let isPrimed = false;
    let activeTarget = null;
    let visibleTarget = null;
    let openTimerId = null;
    let resetTimerId = null;

    function clearOpenTimer() {
      if (openTimerId !== null) {
        cancel(openTimerId);
        openTimerId = null;
      }
    }

    function clearResetTimer() {
      if (resetTimerId !== null) {
        cancel(resetTimerId);
        resetTimerId = null;
      }
    }

    function enter(target) {
      if (!target) {
        return;
      }
      activeTarget = target;
      clearResetTimer();

      if (isPrimed) {
        clearOpenTimer();
        visibleTarget = target;
        onShow(target);
        return;
      }

      if (openTimerId === null) {
        openTimerId = schedule(() => {
          openTimerId = null;
          if (!activeTarget) {
            return;
          }
          isPrimed = true;
          visibleTarget = activeTarget;
          onShow(activeTarget);
        }, openDelayMs);
      }
    }

    function leave(target = null) {
      if (target !== null && target !== activeTarget) {
        return;
      }
      activeTarget = null;

      if (visibleTarget !== null) {
        visibleTarget = null;
        onHide();
      }

      if (!isPrimed) {
        clearOpenTimer();
        return;
      }

      clearResetTimer();
      resetTimerId = schedule(() => {
        resetTimerId = null;
        if (!activeTarget) {
          isPrimed = false;
        }
      }, resetDelayMs);
    }

    function destroy() {
      clearOpenTimer();
      clearResetTimer();
      activeTarget = null;
      visibleTarget = null;
      isPrimed = false;
    }

    function getState() {
      return {
        isPrimed,
        activeTarget,
        visibleTarget,
      };
    }

    return {
      enter,
      leave,
      destroy,
      getState,
    };
  }

  return {
    createTooltipController,
  };
});
