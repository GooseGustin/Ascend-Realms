# Packages

The Ascend Realms project is organized as a monorepo with the following packages:

-   **`app`**: The frontend application, which is a React-based user interface served to a browser tab.
-   **`service`**: The background service, which is a Bun-based application that manages data, state, and serves the frontend.
-   **`shared`**: A package for code that is shared between the `app` and `service` packages, such as type definitions and utility functions.
-   **`extension`**: A browser extension that provides additional functionality, such as site blocking and quick capture.

Each package is located in the `packages/` directory at the root of the project.
