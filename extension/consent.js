const CookieConsent = (() => {
  const controls = "button, [role=button], a[href], input[type=button], input[type=submit]";
  const scopes = '[role=dialog], [role=alertdialog], dialog, [aria-modal=true], [id*="cookie" i], [id*="consent" i], [class*="cookie-banner" i], [class*="consent-banner" i]';
  const cookieContext = /\bcookies?\b|\bconsent\b|\btracking preferences\b|\bcookie[-_ ]?banner\b/i;
  const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  function score(text) {
    const label = normalize(text);
    if (/^(?:reject|decline|refuse|deny|disable) all(?: (?:optional |non essential )?cookies)?$/.test(label)) return 3;
    if (/^(?:(?:allow |accept |use )?(?:only )?(?:strictly )?(?:necessary|essential|required)(?: cookies)?(?: only)?|(?:reject|decline|refuse|deny|disable) (?:optional|additional|non ?essential|non ?necessary|analytics|tracking|marketing|advertising)(?: cookies)?|continue without (?:accepting|consenting))$/.test(label)) return 2;
    if (/^(?:reject|decline|refuse|deny)(?: cookies)?$/.test(label)) return 1;
    if (/^(?:tout refuser|refuser tout|alle ablehnen|nur notwendige cookies|rechazar todo|rechazar todas|rifiuta tutti|alles weigeren|rejeitar tudo|odrzuć wszystko)$/.test(label)) return 3;
    return 0;
  }

  function visibleRect(element) {
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0 || !element.checkVisibility({
      checkOpacity: true, checkVisibilityCSS: true
    })) return null;
    const rect = [Math.max(0, box.left), Math.max(0, box.top),
      Math.min(element.ownerDocument.defaultView.innerWidth, box.right),
      Math.min(element.ownerDocument.defaultView.innerHeight, box.bottom)];
    const frame = element.ownerDocument.defaultView.frameElement;
    if (frame) {
      const frameRect = visibleRect(frame);
      if (!frameRect) return null;
      const offset = frame.getBoundingClientRect();
      const left = frameRect[0] + offset.left - Math.max(0, offset.left) + frame.clientLeft;
      const top = frameRect[1] + offset.top - Math.max(0, offset.top) + frame.clientTop;
      rect[0] = Math.max(frameRect[0], rect[0] + left);
      rect[1] = Math.max(frameRect[1], rect[1] + top);
      rect[2] = Math.min(frameRect[2], rect[2] + left);
      rect[3] = Math.min(frameRect[3], rect[3] + top);
    }
    return rect[0] < rect[2] && rect[1] < rect[3] ? rect : null;
  }

  function labelsOf(element) {
    return [element.getAttribute("aria-label"), element.value, element.textContent]
      .filter(Boolean).map(normalize);
  }

  function findControl({ afterReject = false, exclude = () => false } = {}) {
    const roots = [document];
    const candidates = [];
    for (const root of roots) {
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) roots.push(element.shadowRoot);
        if (element.tagName === "IFRAME" && element.contentDocument && visibleRect(element)) {
          roots.push(element.contentDocument);
        }
        if (!element.matches(controls) || element.matches(':disabled, [aria-disabled="true"]')) continue;
        const labels = labelsOf(element);
        const rank = Math.max(...labels.map(score), 0);
        const settings = labels.some(label => /^(?:(?:manage|customi[sz]e|change) (?:my |your )?cookies?|(?:manage |change )?cookie (?:settings|preferences)|(?:manage |change )?(?:my |your )?preferences|customi[sz]e|more options)$/.test(label));
        const confirmation = afterReject && labels.some(label => /^(?:confirm(?: (?:my )?(?:rejection|choice))?|yes reject(?: all)?|reject all anyway|confirm and reject all)$/.test(label));
        if ((!rank && !settings && !confirmation) || !visibleRect(element)) continue;
        const scope = findScope(element);
        if (!scope) continue;
        const text = normalize(scope.textContent);
        const explicitRejection = labels.some(label => /^(?:confirm (?:my )?rejection|yes reject(?: all)?|reject all anyway|confirm and reject all)$/.test(label));
        const rejectionPrompt = /\b(?:confirm|are you sure|do you want to)\b.{0,80}\b(?:reject|decline|refuse|deny|continue without accepting)\b.{0,80}\bcookies?\b/.test(text);
        const rejectionConfirmation = confirmation && (explicitRejection || rejectionPrompt) &&
          !scope.querySelector('input[type="checkbox"], [role="switch"]');
        const settingsInPanel = settings && scope !== element && scope.matches(scopes) &&
          /\b(?:accept|allow|reject|decline|necessary)\b/.test(text);
        const priority = rank ? rank + 1 : rejectionConfirmation ? 2 : settingsInPanel ? 1 : 0;
        if (!priority) continue;
        const kind = rank || rejectionConfirmation ? "reject" : "settings";
        const label = labels.join("|");
        const signature = `${kind}:${label}:${text.slice(0, 400)}`;
        const candidate = { element, scope, priority, kind, label, signature };
        if (!exclude(candidate)) candidates.push(candidate);
      }
    }
    return candidates.sort((first, second) => second.priority - first.priority)[0];
  }

  function findScope(element) {
    for (let parent = element; parent && parent.tagName !== "HTML";
      parent = parent.parentElement ?? parent.getRootNode().host) {
      const declared = parent.matches(scopes);
      const text = parent.textContent.trim();
      const identifiers = `${parent.id} ${parent.getAttribute("aria-label") ?? ""} ${parent.getAttribute("class") ?? ""}`;
      if (declared && cookieContext.test(`${identifiers} ${text}`)) return parent;
      const contextLimit = parent.tagName === "BODY" ? 350 : 1500;
      if (parent !== element && text.length < contextLimit && cookieContext.test(text) &&
          /\b(?:accept|allow|preferences|consent|necessary|optional)\b/i.test(text)) return parent;
    }
    return null;
  }

  function cropFor(candidate) {
    const rect = candidate && visibleRect(candidate.scope);
    if (!rect) return [0, 0, 1, 1];
    const padding = 36;
    return [
      Math.max(0, (rect[0] - padding) / innerWidth),
      Math.max(0, (rect[1] - padding) / innerHeight),
      Math.min(1, (rect[2] + padding) / innerWidth),
      Math.min(1, (rect[3] + padding) / innerHeight)
    ];
  }

  function canClick(candidate) {
    const { element, scope } = candidate;
    const scopeLabel = `${scope.id} ${scope.getAttribute("aria-label") ?? ""} ${scope.textContent}`;
    if (!element.isConnected || !element.matches(controls) ||
        element.closest('[inert], :disabled, [aria-disabled="true"]') ||
        labelsOf(element).join("|") !== candidate.label ||
        typeof element.click !== "function" || !visibleRect(element) ||
        !/\bcookies?\b|\btracking preferences\b/i.test(scopeLabel)) return false;
    if (element.tagName === "A") {
      if (element.hasAttribute("download") || (element.target && element.target !== "_self")) return false;
      const url = new URL(element.href);
      const current = new URL(element.ownerDocument.URL);
      if (url.origin !== current.origin || url.pathname !== current.pathname || url.search !== current.search) return false;
    }
    const rect = element.getBoundingClientRect();
    const root = element.getRootNode();
    const hit = root.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2);
    if (!element.contains(hit)) return false;
    let frame = element.ownerDocument.defaultView.frameElement;
    while (frame) {
      const box = frame.getBoundingClientRect();
      if (frame.getRootNode().elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2) !== frame) return false;
      frame = frame.ownerDocument.defaultView.frameElement;
    }
    return true;
  }

  function fromVision(x, y, crop) {
    return [
      (crop[0] + x / 1000 * (crop[2] - crop[0])) * innerWidth,
      (crop[1] + y / 1000 * (crop[3] - crop[1])) * innerHeight
    ];
  }

  function visionBox(box, crop) {
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return null;
    return [...fromVision(box[0], box[1], crop), ...fromVision(box[2], box[3], crop)];
  }

  function fromOcr(vision) {
    const lines = vision?.text;
    if (!Array.isArray(lines)) return null;
    const sections = lines.map(line => line.string ?? "").join(" ");
    if (!cookieContext.test(sections)) return null;
    const ranked = lines
      .map(line => ({ rank: score(line.string ?? ""), confidence: line.score ?? 0,
        rect: visionBox(line.bbox, vision.crop) }))
      .filter(line => line.rank && line.confidence >= 0.65 && line.rect)
      .sort((first, second) => second.rank - first.rank || second.confidence - first.confidence);
    if (!ranked.length) return null;
    const [left, top, right, bottom] = ranked[0].rect;
    return [left - 8, top - 5, right + 8, bottom + 5];
  }

  return { findControl, visibleRect, cropFor, fromVision, visionBox, fromOcr, canClick };
})();
