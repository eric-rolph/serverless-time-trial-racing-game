// Many tests simulate minutes or hours of racing: how long they take says more about the machine than about the code.
import { defineConfig } from "vitest/config";

export default defineConfig({ test: { testTimeout: 180_000, hookTimeout: 180_000 } });
