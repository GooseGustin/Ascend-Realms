# Ported Code

This section provides information about the code that has been ported from the previous version of Ascend, known as `ascend-v3`. The ported code is located in the `ported/` directory at the root of the project.

The `ported/` directory contains code that has been copied verbatim from the `ascend-v3` project. This code is not yet integrated into the Ascend Realms application and is not wired to any build. The purpose of the ported code is to serve as a reference and a starting point for the development of the new application.

The following is a list of the modules that have been ported from `ascend-v3`:

-   **`Heatmap365`, `Heatmap90`, `FocusHeatmap`, `AreaChart` and related chart components:** These components are used for visualizing progress and focus data.
-   **`ImageWidget`:** A widget for displaying images in notes.
-   **`FrontmatterService`:** A service for parsing frontmatter from Markdown files.
-   **`MetadataIndexer`:** A service for indexing metadata from notes.
-al **`DailyNoteService`:** A service for managing daily notes.
-   **`NoteEditor`:** The CodeMirror-based note editor.

## Status of Ported Modules

-   **Chart Components:** These components are written in Svelte and will need to be rewritten in React before they can be used in the new application.
-   **`ImageWidget`:** This component is also written in Svelte and will need to be rewritten in React.
-   **`FrontmatterService`:** This service is written in TypeScript and can be used in the new application with minimal changes.
-   **`MetadataIndexer`:** This service is written in TypeScript and can be used in the new application with minimal changes.
-   **`DailyNoteService`:** This service is written in TypeScript and can be used in the new application with minimal changes.
-   **`NoteEditor`:** The note editor is built with CodeMirror 6, and it can be integrated into the new application with minimal changes.

As each module is adapted and integrated into the new application, it will be moved out of the `ported/` directory and into its new home in the appropriate package.
