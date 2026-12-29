import { makeUpBrowser } from "./made-up-browser";

// The working roster on the landing page (try.html). The browser's clock, storage and requests are swapped for made up
// ones before any of the app is loaded, which is why the app comes in with a second import.
makeUpBrowser();
void import("./cafe");
