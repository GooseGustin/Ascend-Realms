import { describe, it, expect } from "bun:test";
import path from "node:path";
import { getCacheDirectory, getDatabasePath, getConfigDir } from "../src/config";

describe("config", () => {
    it("should return the correct cache directory for production", () => {
        const configDir = getConfigDir("production", "/tmp");
        const cacheDir = getCacheDirectory(configDir, "production");
        expect(cacheDir).toBe(path.resolve("/tmp", ".ascend"));
    });

    it("should return the correct cache directory for development", () => {
        const configDir = getConfigDir("development", "/tmp");
        const cacheDir = getCacheDirectory(configDir, "development");
        expect(cacheDir).toBe(path.resolve("/tmp", ".ascend-dev"));
    });

    it("should return the correct database path for production", () => {
        const configDir = getConfigDir("production", "/tmp");
        const dbPath = getDatabasePath(configDir, "production");
        expect(dbPath).toBe(path.resolve("/tmp", ".ascend", "ascend.sqlite"));
    });

    it("should return the correct database path for development", () => {
        const configDir = getConfigDir("development", "/tmp");
        const dbPath = getDatabasePath(configDir, "development");
        expect(dbPath).toBe(path.resolve("/tmp", ".ascend-dev", "ascend.sqlite"));
    });
});
