// Pinned provenance for the Phase 12.1 local reasoning feasibility runtime and models.
//
// Every hash below was verified against the upstream publisher (GitHub release
// digest for llama.cpp archives, Hugging Face `paths-info` LFS object id for
// each GGUF) and computed directly from the extracted runtime files on the
// benchmark machine. Nothing here is a placeholder. All artifacts stay inside
// gitignored `.test-artifacts/local-ai/reasoning/` until WP 12.2–12.7.

export const runtime = {
  id: "llama-cpp-b13793-win32-x64",
  engine: "llama-server",
  license: "MIT",
  upstream: {
    repository: "https://github.com/ggml-org/llama.cpp",
    tag: "b13793",
    commit: "e7cf044795a45a80a7882f2399a462ab7135e521",
    releasedAt: "2026-12-29T07:26:41Z"
  },
  // Audited via PE import table of llama-server.exe, llama-server-impl.dll,
  // llama-common.dll, llama.dll, mtmd.dll, ggml.dll, ggml-base.dll,
  // ggml-cpu-x64.dll, ggml-vulkan.dll, and libomp.dll.
  externalDllDependencies: {
    msvcRuntime: ["VCRUNTIME140.dll", "VCRUNTIME140_1.dll", "MSVCP140.dll"],
    universalCrt: [
      "api-ms-win-crt-convert-l1-1-0.dll",
      "api-ms-win-crt-environment-l1-1-0.dll",
      "api-ms-win-crt-filesystem-l1-1-0.dll",
      "api-ms-win-crt-heap-l1-1-0.dll",
      "api-ms-win-crt-locale-l1-1-0.dll",
      "api-ms-win-crt-math-l1-1-0.dll",
      "api-ms-win-crt-runtime-l1-1-0.dll",
      "api-ms-win-crt-stdio-l1-1-0.dll",
      "api-ms-win-crt-string-l1-1-0.dll",
      "api-ms-win-crt-time-l1-1-0.dll",
      "api-ms-win-crt-utility-l1-1-0.dll"
    ],
    windowsSystem: ["KERNEL32.dll", "WS2_32.dll", "CRYPT32.dll", "ADVAPI32.dll", "PSAPI.DLL"],
    vulkanLoader: ["vulkan-1.dll"]
  }
};

const sharedServerFiles = [
  { name: "llama-server.exe", bytes: 10240, sha256: "5f380ace43f059afd4283e3f486f2bf92993e6b9fe55396aebb362c6d9fec885" },
  { name: "llama-server-impl.dll", bytes: 10710016, sha256: "ef92777cf8a82f9140d89540b1e23882b20956a71daf410b9de9483174dd6bc2" },
  { name: "llama-common.dll", bytes: 8982528, sha256: "5c9d138c47330b5dea53f84de5f3acefd1ebeaca6675a5ddfc79981a54617533" },
  { name: "llama.dll", bytes: 4752384, sha256: "bf3e61e4be82664f6a40defac3fb06395218457da48d0e9118e4628d5687341f" },
  { name: "mtmd.dll", bytes: 3520512, sha256: "631466a48d24a18f1f7431ea2d74ab52f2bcf3a55b7c704ed7995707e3a67aa4" },
  { name: "ggml.dll", bytes: 78848, sha256: "9784e022e6c40a62d0ac50e34c6d1bbdc813a109ade10b5d0875cbba631c7482" },
  { name: "ggml-base.dll", bytes: 892416, sha256: "771aa9bb51213f6c74c0a9aa022c3ee68fb6838a39b2a28c4b36bfcdb92de707" },
  { name: "libomp.dll", bytes: 856064, sha256: "1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40" },
  { name: "LICENSE-LLVM-OpenMP", bytes: 19741, sha256: "fdad1758a9e1f9d5a81e18879b3406772115edc92c24bfa36b70c654f325e8e4" },
  { name: "ggml-cpu-alderlake.dll", bytes: 1546752, sha256: "214a41cb4ebf55110bb9bb1ac7f44d0c6205f93cbb1de45f1a3a8f4d14c16854" },
  { name: "ggml-cpu-cannonlake.dll", bytes: 1784320, sha256: "9a1ad7ff6c2b7a72482daa86c3dc923657c528e4ae58b794c1cf5a325cd0a647" },
  { name: "ggml-cpu-cascadelake.dll", bytes: 1752064, sha256: "41f28b21cb75778fc425541cbaf8fa27cdb04e64c37d809db8e3b11d7a60ad99" },
  { name: "ggml-cpu-cooperlake.dll", bytes: 1761280, sha256: "5484b50bc7f515afad32f662d5eb5c63374d9345a1b5db14a8dbe0624c5ef38c" },
  { name: "ggml-cpu-haswell.dll", bytes: 1555456, sha256: "a97318c8714f203ff608e3afd1cae52df14daf3aea8da2d93c23e275e2942a3c" },
  { name: "ggml-cpu-icelake.dll", bytes: 1762816, sha256: "ddbe31dbbc485b67bf47fcb6f3fedf40b1dc2a60046e47ea5006d278ff6aa60e" },
  { name: "ggml-cpu-ivybridge.dll", bytes: 1421824, sha256: "15a4ff5397df226854ebfc5a190ec12c62924754edd73a74f95ed35184173c68" },
  { name: "ggml-cpu-piledriver.dll", bytes: 1416704, sha256: "6f68892d9dec89f9f30560c9f506e6a99f808e285fce02344ae90ec92433a87e" },
  { name: "ggml-cpu-sandybridge.dll", bytes: 1393152, sha256: "0277a084d9c3b3d7770daa50290656f7c5e3d475541fe5741122c15c2a8aec08" },
  { name: "ggml-cpu-sapphirerapids.dll", bytes: 2041344, sha256: "51bcb80ad10706c987b605dbb63d7889368270a9dc4b273365140f7ae1205838" },
  { name: "ggml-cpu-skylakex.dll", bytes: 1776128, sha256: "e05a59de9fc61e30f6f1fd0bee86ac3261ddd815062c50c6fde1285533034c74" },
  { name: "ggml-cpu-sse42.dll", bytes: 1015808, sha256: "5eed560c12cd3fbdfab7146ff3156718ff178bbbd02903d9dcbcec6c6e3785fb" },
  { name: "ggml-cpu-x64.dll", bytes: 1003008, sha256: "bbb8e73f4b12a1ef57a11fd4ef0d65f8e3a01cfd987dab7feb6469ef41e7a182" },
  { name: "ggml-cpu-zen4.dll", bytes: 1772032, sha256: "4951e7506ba9a4260f336e67142dc7658a361876742b05f6f2ed2fec8c481cdd" }
];

export const runtimeVariants = [
  {
    id: "cpu",
    license: "MIT",
    archive: {
      file: "llama-b13793-bin-win-cpu-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b13793/llama-b13793-bin-win-cpu-x64.zip",
      bytes: 27820144,
      sha256: "e99a7a8c4a5e202fc4e6f50c5aee971fbec8d798e76e8627b721b955b195ed08"
    },
    files: [...sharedServerFiles]
  },
  {
    id: "vulkan",
    license: "MIT",
    archive: {
      file: "llama-b13793-bin-win-vulkan-x64.zip",
      url: "https://github.com/ggml-org/llama.cpp/releases/download/b13793/llama-b13793-bin-win-vulkan-x64.zip",
      bytes: 31223423,
      sha256: "28b10b5de1dda70fd482254c165fc43b081ff696482aab792651de31e6ef547d"
    },
    files: [
      ...sharedServerFiles,
      { name: "ggml-vulkan.dll", bytes: 8555008, sha256: "9c8e2ef27ff538ae7b74f5f7b67c47ef4700af752e609e8d42d33f19f5024065" }
    ]
  }
];

// Official Apache-2.0 GGUF candidates. Note: Qwen/Qwen2.5-3B-Instruct-GGUF was
// explicitly excluded because Hugging Face metadata reports `license:other`
// (Qwen Research License) rather than Apache-2.0.
export const models = [
  {
    id: "qwen2.5-1.5b-instruct-q4_k_m",
    tier: "compact",
    targetProfile: "8 GB RAM / CPU-only",
    quantization: "Q4_K_M",
    file: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
    bytes: 1117320736,
    sha256: "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
    source: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF",
    reference: "91cad51170dc346986eccefdc2dd33a9da36ead9",
    license: "Apache-2.0"
  },
  {
    id: "qwen3-4b-q4_k_m",
    tier: "standard",
    targetProfile: "16 GB+ RAM / Vulkan-capable",
    quantization: "Q4_K_M",
    file: "Qwen3-4B-Q4_K_M.gguf",
    bytes: 2497280256,
    sha256: "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5",
    source: "https://huggingface.co/Qwen/Qwen3-4B-GGUF",
    reference: "bc640142c66e1fdd12af0bd68f40445458f3869b",
    license: "Apache-2.0"
  }
];
