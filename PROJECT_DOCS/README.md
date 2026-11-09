# Ascend Realms - Project Documentation

## Project Overview

Ascend Realms is a local-first workspace designed for focused work, organized around the concept of "Realms". Each Realm represents a specific area of work, such as Coding, Studying, or Writing, and comes with its own set of notes, a customized user interface, widgets, and user-defined focus presets.

The application is architected as a local-first system, where the user's Markdown files are the single source of truth. A background service, running locally, serves the user interface to a pinned browser tab. This design ensures that the user always owns and controls their data.

**Current Status:** The core design of the application is complete, but the application code is still in the early stages of development.

### Key Architectural Characteristics

*   **Local-First:** User data is stored locally in Markdown files.
*   **Service-UI-Extension Model:** The system is composed of a background service, a browser-based UI, and a browser extension.
*   **Bun-based Monorepo:** The project is a monorepo managed with Bun, containing several packages for the different parts of the application.

## Documentation Structure

This directory contains a comprehensive overview of the Ascend Realms project, including its architecture, package structure, development setup, and key design decisions. The documentation is organized into the following sections:

*   **Packages:** Detailed descriptions of each package within the monorepo (`app`, `service`, `shared`, `extension`).
*   **Development and Scripts:** Information on how to set up the development environment, run the application, and use the available scripts.
*   **Vault and Data:** An explanation of the vault structure, how data is stored, and the overall data flow within the application.
*   **ADR Summary:** A summary of the key architectural decision records (ADRs) that have shaped the project.
*   **Ported Code:** Information about the code that has been ported from the previous version of Ascend.

## Core Concepts

### Realms

A Realm is a self-contained workspace for a specific area of work. For example, you might have a Realm for "Coding," another for "Studying," and a third for "Writing." Each Realm has its own set of notes, a customized user interface, and a collection of widgets and focus presets. This allows you to create a tailored environment for each of your projects, helping you to stay focused and organized.

### The Vault

The vault is the heart of Ascend Realms. It is a local directory on your computer that contains all of your notes, which are stored as Markdown files. The vault is the single source of truth for the application, and you can access and edit your notes with any text editor. This ensures that you always own and control your data.

### Local-First

Ascend Realms is a local-first application, which means that your data is stored locally on your computer, and the application works offline. This is in contrast to cloud-based applications, where your data is stored on a remote server. The local-first approach has several advantages, including:

-   **Data Ownership:** You own and control your data.
-   **Offline Access:** You can access and edit your notes even when you are not connected to the internet.
-   **Improved Performance:** The application is faster and more responsive because it does not need to communicate with a remote server.

---

**One-document handoff:** [`../HANDOFF.md`](../HANDOFF.md) is the single file to hand an AI assistant that cannot read the repo — the full context plus the ordered task list that finishes Stage 1.
