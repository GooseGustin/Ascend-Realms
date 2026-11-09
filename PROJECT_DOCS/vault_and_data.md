# Vault and Data

This section explains the vault structure, how data is stored, and the overall data flow within the application.

## Vault Structure

The user's data is stored in a local directory called the "vault". The vault is a collection of Markdown files that are organized into a specific directory structure. The vault is the single source of truth for the application.

The vault has the following structure:

-   **`Core/`**: Contains notes that are not specific to any Realm, such as daily notes, goals, and the user's profile.
-   **`<Realm>/`**: Each Realm has its own directory, which contains the notes for that Realm.
    -   **`.realm.md`**: A configuration file for the Realm, which defines the Realm's name, purpose, and view settings.
    -   **`Tasks.md`**: A file for storing the Realm's tasks.
    -   **`Projects/`**: A directory for storing the Realm's projects.

The following is an example of a `.realm.md` file:

```yaml
---
name: Coding
purpose: To build awesome things.
view:
  - type: tasks
  - type: notes
---
```

This file defines a Realm with the name "Coding" and the purpose "To build awesome things." The `view` property defines the layout of the Realm's user interface, which in this case consists of a tasks panel and a notes panel.

## Data Flow

The data flow in Ascend Realms is as follows:

1.  The user creates and edits Markdown files in their vault.
2.  The `service` package watches the vault for changes and updates its internal state accordingly.
3.  The `service` package serves the frontend application to a browser tab.
4.  The frontend application communicates with the `service` package via a RESTful API and a WebSocket connection to get the latest data and state.

## Database

The `service` package uses a SQLite database to cache data from the vault. The database is used to improve performance and to provide features such as full-text search.

The database schema is defined in the `packages/service/src/db/schema/` directory. The schema is versioned, and migrations are run automatically when the service starts.
