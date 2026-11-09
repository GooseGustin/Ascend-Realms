/**
 * Registers a DOM on globalThis before any app test runs. Bun's test runner
 * has no DOM of its own, and React and Testing Library both expect one.
 * happy-dom's own registration helper ships as a second package,
 * @happy-dom/global-registrator — it binds every global with the correct
 * `this`, which a hand-rolled copy of Window's own properties cannot
 * promise (addEventListener and friends would silently break once called
 * un-prefixed). Added alongside happy-dom rather than reimplemented here.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
