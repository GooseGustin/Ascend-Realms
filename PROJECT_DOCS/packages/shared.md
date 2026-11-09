# Shared Package

The `shared` package contains code that is shared between the `app` and `service` packages. This includes type definitions, utility functions, and other shared code.

## Key Contents

-   **Type Definitions:** The `shared` package defines the data structures that are used by both the frontend and the backend, such as `Note`, `Realm`, and `Task`.
-   **Utility Functions:** The `shared` package contains utility functions that are used by both the frontend and the backend.

## Directory Structure

The `shared` package has a simple directory structure:

-   **`src/`**: Contains the source code for the shared package.
    -   **`index.ts`**: The entry point of the package, which exports all of the shared code.
-   **`tsconfig.json`**: The TypeScript configuration file.

## Type Definitions

The `index.ts` file in the `src/` directory exports all of the shared code, including the type definitions. The following is an example of the `Note` type definition:

```typescript
export interface Note {
  path: string;
  content: string;
  frontmatter: {
    [key: string]: any;
  };
}
```

By sharing type definitions between the `app` and `service` packages, we can ensure that the data structures are consistent across the entire application. This also allows us to take advantage of TypeScript's type-checking capabilities to catch errors at compile time.
