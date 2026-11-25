/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 生产环境真实后端地址，例如 https://api.example.com；缺省走同源 /api */
  readonly VITE_API_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
