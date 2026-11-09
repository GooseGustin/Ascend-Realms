# Service Package

The `service` package is the backend of Ascend Realms. It is a Bun-based application that runs in the background and is responsible for managing data, state, and serving the frontend application.

## Key Responsibilities

-   **Data Management:** The service manages the user's data, which is stored in Markdown files in a local "vault".
-   **State Management:** The service holds the application state, which is shared with the frontend via a WebSocket connection.
-   **API Server:** The service exposes a RESTful API for the frontend to interact with.
-   **Frontend Serving:** The service serves the frontend application to a browser tab.

## Directory Structure

The `service` package has the following directory structure:

-   **`src/`**: Contains the source code for the service.
    -   **`api.ts`**: Defines the API endpoints for the service.
    -   **`cli.ts`**: The command-line interface for the service.
    -   **`config.ts`**: Manages the configuration for the service.
    -   **`database.ts`**: Manages the SQLite database used by the service.
    -   **`index.ts`**: The entry point of the service.
    -   **`indexer.ts`**: Indexes the user's notes for searching.
    -   **`server.ts`**: The main server logic for the service.
    -   **`vault.ts`**: Manages the user's vault of Markdown files.
-   **`tests/`**: Contains the tests for the service.
-   **`tsconfig.json`**: The TypeScript configuration file.

## API Server

The `api.ts` file defines the API endpoints for the service. The API is built using the `Hono` library, which is a lightweight and fast web framework for Bun.

The following is an example of an API endpoint that returns a note from the vault:

```typescript
import { Hono } from 'hono';
import { vault } from './vault';

const app = new Hono();

app.get('/api/notes/:path', async (c) => {
  const { path } = c.req.param();
  const note = await vault.getNote(path);
  return c.json(note);
});

export type AppType = typeof app;
```
