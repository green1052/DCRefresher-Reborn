import {WxtVitest} from "wxt/testing/vitest-plugin";
import {defineConfig} from "vitest/config";

export default defineConfig({
    plugins: [WxtVitest()],
    test: {
        environment: "node",
        include: ["tests/**/*.test.ts"],
    },
});
