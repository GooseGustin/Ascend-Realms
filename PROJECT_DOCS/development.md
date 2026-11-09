# Development and Scripts

This section provides information on how to set up the development environment, run the application, and use the available scripts.

## Development Environment

To set up the development environment, you will need to have [Bun](https://bun.sh/) installed on your system. Once you have Bun installed, you can follow these steps:

1.  Clone the repository.
2.  Run `bun install` at the root of the project to install the dependencies.
3.  Run `bun run dev` to start the development server.

The `dev` script will start the `service` and `app` packages in development mode. The service will run in the background, and the app will be served at `http://localhost:5173`.

## Available Scripts

The following scripts are available at the root of the project:

-   **`dev`**: Starts the development server.
-   **`dev:service`**: Starts the `service` package in development mode.
-   **`dev:app`**: Starts the `app` package in development mode.
-   **`build`**: Builds the `shared` and `app` packages.
-   **`test`**: Runs the tests for the project.
-   **`typecheck`**: Type-checks the `shared`, `service`, and `app` packages.
-   **`ascend`**: Runs the command-line interface for the `service` package.
-   **`start`**: Starts the `service` package in production mode.
-   **`stop`**: Stops the `service` package.
-   **`status`**: Shows the status of the `service` package.

## The `dev.ts` Script

The `dev.ts` script, located in the `scripts/` directory, is responsible for starting the development server. The script uses the `concurrently` library to run the `dev:service` and `dev:app` scripts in parallel.

The `dev:service` script starts the `service` package in development mode. The service is started with the `--watch` flag, which tells Bun to automatically restart the service when any of the files in the `src/` directory are changed.

The `dev:app` script starts the `app` package in development mode. The app is started with the Vite development server, which provides features such as hot module replacement (HMR) and fast builds.
