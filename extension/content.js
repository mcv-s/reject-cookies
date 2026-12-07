(() => {
  const OVERLAY_MS = 5_000;
  const FADE_IN_MS = 300;
  const FADE_OUT_MS = 500;
  const SETTLE_MS = 1_500;
  const DOM_QUIET_MS = 250;
  const DOM_MAX_WAIT_MS = 1_000;
  const SEARCH_MS = 20_000;
  const OCR_RETRY_MS = 8_000;
  const RETRY_MS = 450;
  const AUTO_RECHECK_MS = 2_500;
  const FOLLOW_UP_MS = 5_000;
  const FOLLOW_UP_LIMIT = 3;
  let scan;
  let visitTimer;
  let overlay;
  let overlayTimer;
  let layoutRevision = 0;

  function removeOverlay() {
    clearTimeout(overlayTimer);
    overlay?.animation?.cancel();
    overlay?.host.remove();
    overlay = undefined;
  }

  function fadeOut() {
    if (!overlay || overlay.dismissing) return;
    const effect = overlay;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      removeOverlay();
      return;
    }
    clearTimeout(overlayTimer);
    const opacity = getComputedStyle(effect.host).opacity;
    effect.animation?.cancel();
    effect.dismissing = true;
    effect.animation = effect.host.animate([{ opacity }, { opacity: 0 }], {
      duration: FADE_OUT_MS, easing: "ease-out", fill: "forwards"
    });
    effect.animation.onfinish = () => {
      if (overlay === effect) removeOverlay();
    };
  }

  function stop(animate = false) {
    layoutRevision++;
    if (scan) {
      scan.cancelled = true;
      scan.clickListener?.abort();
    }
    if (animate) fadeOut();
    else removeOverlay();
  }

  function area([left, top, right, bottom]) {
    return Math.max(0, right - left) * Math.max(0, bottom - top);
  }

  function similarity(a, b) {
    const shared = area([Math.max(a[0], b[0]), Math.max(a[1], b[1]),
      Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
    return shared / (area(a) + area(b) - shared);
  }

  function drawMask(ctx, mask, crop) {
    if (!Array.isArray(mask) || !mask.length) return false;
    const polygons = typeof mask[0] === "number" ? [mask] : mask;
    const outlines = polygons.filter(polygon => Array.isArray(polygon) && polygon.length >= 6 &&
      polygon.length % 2 === 0 && polygon.every(Number.isFinite));
    if (!outlines.length) return false;
    ctx.beginPath();
    for (const outline of outlines) {
      ctx.moveTo(...CookieConsent.fromVision(outline[0], outline[1], crop));
      for (let index = 2; index < outline.length; index += 2) {
        ctx.lineTo(...CookieConsent.fromVision(outline[index], outline[index + 1], crop));
      }
      ctx.closePath();
    }
    ctx.fill("evenodd");
    return true;
  }

  function paintOverlay(ctx, target, vision) {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "rgba(0, 0, 0, 0.75)";
    ctx.fillRect(0, 0, innerWidth, innerHeight);
    ctx.globalCompositeOperation = "destination-out";
    ctx.fillStyle = "#000";

    let targetMask;
    let bestOverlap = 0.55;
    for (const object of vision?.objects ?? []) {
      if (!object.mask?.length || object.name === "text") continue;
      const box = CookieConsent.visionBox(object.bbox, vision.crop);
      const overlap = box ? similarity(box, target) : 0;
      if (overlap > bestOverlap) {
        targetMask = object.mask;
        bestOverlap = overlap;
      }
    }

    if (!drawMask(ctx, targetMask, vision?.crop)) {
      const [left, top, right, bottom] = target;
      ctx.beginPath();
      ctx.roundRect(left, top, right - left, bottom - top, 4);
      ctx.fill();
    }
  }

  function showOverlay(target, vision) {
    if (overlay) {
      if (!overlay.dismissing) {
        overlay.target = target;
        paintOverlay(overlay.context, target, vision);
      }
      return;
    }
    const host = document.createElement("div");
    host.setAttribute("data-reject-cookies-overlay", "");
    host.setAttribute("aria-hidden", "true");
    host.setAttribute("popover", "manual");
    host.style.setProperty("all", "initial");
    for (const [key, value] of Object.entries({
      position: "fixed", inset: "0", margin: "0", padding: "0",
      border: "0", background: "transparent", width: "100vw", height: "100vh",
      overflow: "hidden", "pointer-events": "none", "z-index": "2147483647"
    })) host.style.setProperty(key, value, "important");

    const canvas = document.createElement("canvas");
    canvas.style.cssText = "display:block;width:100%;height:100%;pointer-events:none";
    host.attachShadow({ mode: "closed" }).append(canvas);
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(innerWidth * scale);
    canvas.height = Math.round(innerHeight * scale);
    const ctx = canvas.getContext("2d");
    ctx.scale(canvas.width / innerWidth, canvas.height / innerHeight);
    paintOverlay(ctx, target, vision);

    document.documentElement.append(host);
    host.showPopover();
    overlay = { host, context: ctx, target };
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      overlay.animation = host.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: FADE_IN_MS, easing: "ease-out"
      });
    }
    overlayTimer = setTimeout(fadeOut, OVERLAY_MS);
  }

  function isActive(job) {
    return scan === job && !job.cancelled && !document.hidden;
  }

  function displayCandidate(job) {
    if (!isActive(job) || job.shownAt || !job.candidate?.element.isConnected) return;
    const target = CookieConsent.visibleRect(job.candidate.element);
    if (!target) return;
    showOverlay(target);
    watchClick(job, job.candidate);
    job.shownAt = performance.now();
    job.finished = true;
  }

  function askEligibility() {
    return chrome.runtime.sendMessage({ type: "eligible" }).catch(() => "retry");
  }

  function findCandidate(job) {
    return CookieConsent.findControl({
      afterReject: job.afterReject,
      exclude: candidate => (job.actions.length && candidate.kind === "settings") ||
        job.actions.some(clicked => clicked &&
          (clicked.signature === candidate.signature ||
            (clicked.element === candidate.element && clicked.label === candidate.label)))
    });
  }

  function followUp(job, candidate) {
    stop(true);
    if (job.actions.length >= FOLLOW_UP_LIMIT) return;
    const now = performance.now();
    const next = {
      manual: job.manual, eligible: true, deadline: now + FOLLOW_UP_MS,
      nextImageCheck: now + 2_500, actions: [...job.actions, candidate],
      afterReject: candidate?.kind !== "settings"
    };
    scan = next;
    setTimeout(() => inspect(next), RETRY_MS);
  }

  function watchClick(job, candidate) {
    if (job.clickListener && job.watchedControl === candidate?.element) return;
    job.clickListener?.abort();
    job.clickListener = new AbortController();
    job.watchedControl = candidate?.element;
    (candidate?.element ?? window).addEventListener("click", event => {
      if (!event.isTrusted || !isActive(job) || (!candidate && !inCutout(event))) return;
      followUp(job, candidate);
    }, { capture: true, signal: job.clickListener.signal });
  }

  function inCutout(event) {
    if (!overlay) return false;
    const [left, top, right, bottom] = overlay.target;
    return event.clientX >= left && event.clientX <= right &&
      event.clientY >= top && event.clientY <= bottom;
  }

  async function autoClick(job, candidate) {
    const allowed = await chrome.runtime.sendMessage({
      type: "allow-auto-click", manual: job.manual
    }).catch(() => false);
    if (!allowed || !isActive(job)) return false;
    const current = findCandidate(job);
    if (current?.element !== candidate.element || current.label !== candidate.label ||
        current.kind !== candidate.kind ||
        !CookieConsent.canClick(current)) return false;
    followUp(job, current);
    current.element.click();
    return true;
  }

  async function recheckAutoClick(job) {
    const { autoClick: enabled } = await chrome.storage.local.get("autoClick").catch(() => ({}));
    if (!enabled || !isActive(job)) return;
    const deadline = Math.min(job.deadline, performance.now() + AUTO_RECHECK_MS);

    async function recheck() {
      if (!isActive(job) || !overlay || overlay.dismissing || performance.now() >= deadline) return;
      const candidate = findCandidate(job);
      if (candidate && await autoClick(job, candidate)) return;
      if (isActive(job)) setTimeout(recheck, RETRY_MS);
    }

    setTimeout(recheck, RETRY_MS);
  }

  function waitForDomQuiet() {
    return new Promise(resolve => {
      let quietTimer;
      const observer = new MutationObserver(restartQuietTimer);
      const limit = setTimeout(finish, DOM_MAX_WAIT_MS);

      function finish() {
        observer.disconnect();
        clearTimeout(limit);
        clearTimeout(quietTimer);
        resolve();
      }

      function restartQuietTimer() {
        clearTimeout(quietTimer);
        quietTimer = setTimeout(finish, DOM_QUIET_MS);
      }

      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributeFilter: ["class", "style", "hidden", "open", "aria-hidden"]
      });
      restartQuietTimer();
    });
  }

  function retryInspection(job) {
    if (performance.now() < job.deadline) setTimeout(() => inspect(job), RETRY_MS);
  }

  async function inspect(job, eligibility) {
    if (!isActive(job) || performance.now() >= job.deadline) return;
    if (!job.eligible) {
      const result = await (eligibility ?? askEligibility());
      if (!isActive(job)) return;
      if (result === "visited") {
        job.finished = true;
        return;
      }
      if (result !== "new") {
        retryInspection(job);
        return;
      }
      job.eligible = true;
    }

    if (performance.now() < job.nextImageCheck && !findCandidate(job)) {
      retryInspection(job);
      return;
    }

    await waitForDomQuiet();
    if (!isActive(job) || performance.now() >= job.deadline) return;

    const candidate = findCandidate(job);
    if (candidate && await autoClick(job, candidate)) return;
    if (!isActive(job)) return;
    const now = performance.now();
    if (!candidate && now < job.nextImageCheck) {
      retryInspection(job);
      return;
    }
    job.candidate = candidate;
    job.captureId = crypto.randomUUID?.() ?? String(Math.random());
    const revision = layoutRevision;
    const initial = candidate && CookieConsent.visibleRect(candidate.element);
    const fallback = candidate && setTimeout(() => displayCandidate(job), 700);
    const result = await chrome.runtime.sendMessage({
      type: "inspect", manual: job.manual, scanId: job.captureId, crop: CookieConsent.cropFor(candidate)
    }).catch(() => null);
    clearTimeout(fallback);
    if (!isActive(job)) return;
    if (result?.status === "retry" && candidate) {
      displayCandidate(job);
      if (job.shownAt) recheckAutoClick(job);
    }
    if (result?.status === "ready") {
      job.nextImageCheck = now + OCR_RETRY_MS;
      const liveCandidate = findCandidate(job);
      if (liveCandidate && await autoClick(job, liveCandidate)) return;
      if (!isActive(job)) return;
      const current = liveCandidate && CookieConsent.visibleRect(liveCandidate.element);
      const sameControl = candidate?.element === liveCandidate?.element;
      const aligned = revision === layoutRevision &&
        (!initial || (sameControl && current && similarity(initial, current) >= 0.9));
      const target = current || (aligned && CookieConsent.fromOcr(result.vision));
      if (target && area(target) > 0) {
        if (!job.shownAt || (overlay && (!sameControl || (aligned && result.vision)))) {
          showOverlay(target, aligned ? result.vision : undefined);
        }
        watchClick(job, current ? liveCandidate : undefined);
        job.finished = true;
        recheckAutoClick(job);
        return;
      }
    }
    if (job.shownAt) return;
    retryInspection(job);
  }

  function settle(manual = false) {
    if (manual) stop();
    else if (scan) return;
    const job = {
      manual, eligible: manual, deadline: performance.now() + SEARCH_MS,
      nextImageCheck: 0, actions: []
    };
    scan = job;
    const eligibility = manual ? undefined : askEligibility();
    setTimeout(() => inspect(job, eligibility), SETTLE_MS);
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message.type === "captured" && scan?.captureId === message.scanId) displayCandidate(scan);
    if (message.type === "scan-tab") {
      settle(true);
      respond(true);
    }
  });

  function scheduleVisit(delay) {
    clearTimeout(visitTimer);
    visitTimer = setTimeout(async () => {
      const remaining = await chrome.runtime.sendMessage({ type: "visit" }).catch(() => null);
      if (typeof remaining === "number") scheduleVisit(remaining);
    }, delay);
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (!document.hidden) settle();
    scheduleVisit(0);
  }, { once: true });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stop();
      if (!scan?.finished) scan = undefined;
    } else if (document.readyState !== "loading") settle();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      scan = undefined;
      scheduleVisit(0);
      settle();
    }
  });
  window.addEventListener("pagehide", () => {
    clearTimeout(visitTimer);
    stop();
  });
  window.addEventListener("keydown", event => {
    if (event.key !== "Escape" || (!scan && !overlay)) return;
    if (overlay) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    stop(true);
  }, true);
  window.addEventListener("pointerdown", event => {
    if (!overlay) return;
    if (event.composedPath().includes(scan?.watchedControl) || inCutout(event)) fadeOut();
    else stop(true);
  }, true);
  window.addEventListener("scroll", () => {
    layoutRevision++;
    removeOverlay();
  }, { capture: true, passive: true });
  window.addEventListener("resize", () => {
    layoutRevision++;
    removeOverlay();
  });
})();
