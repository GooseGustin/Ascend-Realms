# App Package

The `app` package contains the frontend application for Ascend Realms. It is a React-based single-page application (SPA) that is served to a browser tab by the `service` package.

## Key Technologies

-   **React:** The core UI library.
-   **Vite:** The build tool and development server.
-   **CodeMirror:** The text editor used for editing Markdown notes.
-   **Tailwind CSS:** The CSS framework for styling the application.

## Directory Structure

The `app` package has the following directory structure:

-   **`src/`**: Contains the source code for the application.
    -   **`api.ts`**: Defines the API client for communicating with the `service` package.
    -   **`App.tsx`**: The root component of the application.
    -   **`main.tsx`**: The entry point of the application.
    -   **`components/`**: Contains reusable UI components.
    -   **`styles/`**: Contains the global CSS styles for the application.
-   **`index.html`**: The main HTML file for the application.
-   **`vite.config.ts`**: The configuration file for Vite.
-   **`tsconfig.json`**: The TypeScript configuration file.

## API Client

The `api.ts` file defines the API client for communicating with the `service` package. The API client is created using the `hc` library, which is a lightweight and type-safe RPC client for Bun.

The following is an example of how the API client is used to fetch a note from the service:

```typescript
import { hc } from 'hono/client';
import type { AppType } from '@ascend-realms/service';

const client = hc<AppType>('/');

async function getNote(path: string) {
  const res = await client.api.notes[':path'].$get({
    param: { path },
  });
  const data = await res.json();
  return data;
}
```
