# Reject Cookies

A Manifest V3 extension for Microsoft Edge and Chromium browsers. On the first visit to a site, it waits 1.5 seconds after the page’s initial content loads, then uses Cactus Compute’s Mirage model to analyze the visible page. Before each capture, it looks for 250 ms without DOM changes. If the page keeps updating, it proceeds after at most one extra second. When it identifies a cookie rejection control, the rest of the page fades to 75% darkness.

Click the undimmed control to apply the site’s choice yourself. Press Escape to fade the overlay away in half a second. The fade also starts automatically after five seconds. The overlay respects the browser’s reduced-motion preference.

Use **Scan this tab** in the toolbar popup to check a page again. The trash button clears the extension’s visited list. A website can still remember a cookie choice it saved previously.

Turn on **Auto-click** in the popup to press recognizable cookie controls automatically. After an automatic or manual click, the extension rechecks for up to five seconds and can handle up to three follow-up steps on the same page. It can open an identified cookie settings panel, press a rejection control, or confirm an explicit rejection. Controls located from the screenshot alone are left for you to click.

## Load the extension

1. Open `edge://extensions` in Edge or `chrome://extensions` in Chrome.
2. Turn on **Developer mode**, select **Load unpacked**, and choose the `extension` folder.
3. Open a site with a cookie banner. Click the extension’s toolbar icon to see which sites have been recorded.

A site is recorded after it has been open for more than ten seconds. HTTP and HTTPS share an entry, a leading `www.` is ignored, and other subdomains have their own entries. Leaving or closing a site sooner keeps it eligible on the next visit.

## Local inference

The packaged [Cactus WebAssembly runtime](https://huggingface.co/Cactus-Compute/cactus/tree/d5ad8824d2f5305114f9b2eceb1e7c682b4edfc1/releases/4.1.4) and [Mirage weights](https://huggingface.co/Cactus-Compute/mirage/tree/76c1e9e53381aca8fc3843c636216c96ff220122) run inside the extension. No account or separate service is needed. Screenshots are processed in memory on the device. The extension saves visited hostnames and its settings locally.

The all-sites permission enables automatic capture on the active tab. The extension looks for late banners for up to 20 seconds and retries image analysis during that window. It uses the control’s bounds for the cutout while Mirage runs or when Mirage has no matching mask. Banners with unclear controls or unreadable labels can go undetected.
