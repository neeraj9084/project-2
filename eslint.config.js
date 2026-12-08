export default [
    { ignores: ["node_modules/**", "videoapp-frontend/**", "public/**", "coverage/**"] },
    {
        files: ["src/**/*.js", "scripts/**/*.js", "tests/**/*.js"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: {
                Buffer: "readonly", process: "readonly", console: "readonly", global: "readonly",
                setTimeout: "readonly", clearTimeout: "readonly", setInterval: "readonly", clearInterval: "readonly",
                setImmediate: "readonly", clearImmediate: "readonly", URL: "readonly", URLSearchParams: "readonly",
                TextDecoder: "readonly", TextEncoder: "readonly", AbortController: "readonly", AbortSignal: "readonly", structuredClone: "readonly",
                fetch: "readonly", FormData: "readonly", Blob: "readonly", Request: "readonly", Response: "readonly",
            },
        },
        rules: {
            "no-undef": "error",
            "no-unreachable": "error",
            "no-dupe-args": "error",
            "no-dupe-keys": "error",
            "no-duplicate-case": "error",
            "no-func-assign": "error",
            "no-import-assign": "error",
            "no-unsafe-finally": "error",
            "no-async-promise-executor": "error",
            "no-unused-vars": ["warn", { args: "none", caughtErrors: "none" }],
        },
    },
];
