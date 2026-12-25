import { ASCEND_VERSION } from "@ascend/shared";

/** The Service's release, one constant shared with the app and the extension. */
export const VERSION: string = ASCEND_VERSION;

export const HELP = `Ascend Realms local Service

Usage:
  ascend [start|stop|status] [options]
  ascend --vault <path> [options]
  ascend install | uninstall | update
  ascend config get <key>
  ascend config set <key> <value>

Options:
  --vault <path>       Establish and use a vault before starting
  --dev                Use development config and cache directories
  --config-dir <path>  Override the application configuration directory
  --help               Show this help
  --version            Show the version
`;
