{
  "targets": [
    {
      "target_name": "windows_spooler",
      "sources": ["windows_spooler.cc"],
      "defines": ["NAPI_VERSION=8", "WIN32_LEAN_AND_MEAN", "NOMINMAX"],
      "libraries": ["Winspool.lib"],
      "msvs_settings": {
        "VCCLCompilerTool": {
          "ExceptionHandling": 1,
          "RuntimeTypeInfo": false
        }
      }
    }
  ]
}
