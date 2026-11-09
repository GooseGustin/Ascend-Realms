# ADR Summary

This section provides a summary of the key architectural decision records (ADRs) that have shaped the project. The full ADRs can be found in the `docs/adr/` directory.

-   **ADR-0003: Ascend becomes a local-first desktop app around Realms.** This ADR establishes the core concept of Realms and the local-first architecture of the application, which gives users full ownership and control over their data.

-   **ADR-0005: The workspace is a browser tab served by a local service.** This ADR decides that the user interface will be a browser tab rather than a native desktop application, in order to reduce development complexity and leverage the modern web platform.

-   **ADR-0006: The service runs on Bun.** This ADR chooses Bun as the runtime for the background service, due to its high performance and all-in-one toolchain.

-   **ADR-0008: Committed tasks link source and daily note by block id.** This ADR defines the mechanism for linking tasks between different notes, which allows for more flexible and powerful task management workflows.

-   **ADR-0011: Widgets are generic and read a versioned data contract.** This ADR establishes the principle of using generic widgets that can be configured for different purposes, which makes the application more flexible and extensible.

-   **ADR-0013: Sessions and presets are vault files, the tab log is not.** This ADR decides that session and preset data will be stored in the vault, while the tab log will be stored in the SQLite database. This ensures that the user's most important data is stored in a human-readable and portable format.

-   **ADR-0015: The steward is an assistant with app-driven retrieval.** This ADR defines the role of the AI assistant, or "Steward," in the application, and specifies that it will use an app-driven retrieval mechanism to ensure that it only has access to the data that is relevant to the user's current context.

-   **ADR-0017: The service has no tray icon.** This ADR decides that the background service will not have a tray icon, in order to reduce clutter and simplify the user experience.

-   **ADR-0019: Native messaging for service discovery.** This ADR chooses native messaging as the mechanism for the browser extension to discover the background service. This is a secure and reliable method of communication between the extension and the service.

-   **ADR-0021: Projects are folders.** This ADR defines the convention of representing projects as folders in the vault. This is a simple and intuitive way to organize projects, and it is compatible with existing file management tools.

-   **ADR-0027: The AI studio prototype is copied from, not built on.** This ADR clarifies that the AI Studio prototype is a source of inspiration and reusable code, but not the foundation of the Ascend Realms application. This is because the prototype was not designed to be a long-term, maintainable product.

