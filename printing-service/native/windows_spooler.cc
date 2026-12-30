#include <node_api.h>

#include <windows.h>
#include <winspool.h>

#include <algorithm>
#include <string>
#include <vector>

namespace {

struct PrintWork {
  napi_async_work async_work = nullptr;
  napi_deferred deferred = nullptr;
  std::wstring printer_name;
  std::wstring document_name;
  std::vector<unsigned char> data;
  std::wstring error;
  DWORD job_id = 0;
  DWORD bytes_written = 0;
};

std::wstring FormatSystemError(DWORD error_code) {
  LPWSTR message_buffer = nullptr;
  const DWORD size = FormatMessageW(
      FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
      nullptr,
      error_code,
      MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
      reinterpret_cast<LPWSTR>(&message_buffer),
      0,
      nullptr);

  if (size == 0 || message_buffer == nullptr) return L"";
  std::wstring message(message_buffer, size);
  LocalFree(message_buffer);
  while (!message.empty() && (message.back() == L'\r' || message.back() == L'\n' || message.back() == L' ')) {
    message.pop_back();
  }
  return message;
}

std::wstring MakeError(const wchar_t* action, const std::wstring& printer_name, DWORD error_code) {
  std::wstring message = L"Windows could not ";
  message += action;
  if (!printer_name.empty()) {
    message += L" for printer queue '";
    message += printer_name;
    message += L"'";
  }
  message += L" (error ";
  message += std::to_wstring(error_code);
  const std::wstring system_message = FormatSystemError(error_code);
  if (!system_message.empty()) {
    message += L": ";
    message += system_message;
  }
  message += L").";
  return message;
}

bool ReadString(napi_env env, napi_value value, const char* field_name, std::wstring* result) {
  napi_valuetype type;
  if (napi_typeof(env, value, &type) != napi_ok || type != napi_string) {
    std::string message = field_name;
    message += " must be a string.";
    napi_throw_type_error(env, nullptr, message.c_str());
    return false;
  }

  size_t length = 0;
  if (napi_get_value_string_utf16(env, value, nullptr, 0, &length) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Could not read the printer request string.");
    return false;
  }

  std::vector<char16_t> buffer(length + 1);
  size_t copied = 0;
  if (napi_get_value_string_utf16(env, value, buffer.data(), buffer.size(), &copied) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Could not read the printer request string.");
    return false;
  }
  if (std::find(buffer.begin(), buffer.begin() + copied, u'\0') != buffer.begin() + copied) {
    napi_throw_type_error(env, nullptr, "Printer request strings cannot contain a null character.");
    return false;
  }
  result->assign(reinterpret_cast<const wchar_t*>(buffer.data()), copied);
  return true;
}

void ExecutePrint(napi_env, void* data) {
  auto* work = static_cast<PrintWork*>(data);
  HANDLE printer = nullptr;

  if (!OpenPrinterW(const_cast<LPWSTR>(work->printer_name.c_str()), &printer, nullptr)) {
    work->error = MakeError(L"open the printer queue", work->printer_name, GetLastError());
    return;
  }

  DOC_INFO_1W document{};
  document.pDocName = const_cast<LPWSTR>(work->document_name.c_str());
  document.pDatatype = const_cast<LPWSTR>(L"RAW");
  const DWORD job_id = StartDocPrinterW(printer, 1, reinterpret_cast<LPBYTE>(&document));
  if (job_id == 0) {
    work->error = MakeError(L"start a raw print job", work->printer_name, GetLastError());
    ClosePrinter(printer);
    return;
  }

  const auto abort_job = [&]() {
    AbortPrinter(printer);
    ClosePrinter(printer);
  };

  if (!StartPagePrinter(printer)) {
    work->error = MakeError(L"start the printer page", work->printer_name, GetLastError());
    abort_job();
    return;
  }

  DWORD bytes_written = 0;
  if (!WritePrinter(
          printer,
          work->data.data(),
          static_cast<DWORD>(work->data.size()),
          &bytes_written)) {
    work->error = MakeError(L"send receipt data to the printer", work->printer_name, GetLastError());
    abort_job();
    return;
  }
  if (bytes_written != work->data.size()) {
    work->error = L"Windows accepted only ";
    work->error += std::to_wstring(bytes_written);
    work->error += L" of ";
    work->error += std::to_wstring(work->data.size());
    work->error += L" receipt bytes.";
    abort_job();
    return;
  }

  if (!EndPagePrinter(printer)) {
    work->error = MakeError(L"finish the printer page", work->printer_name, GetLastError());
    abort_job();
    return;
  }
  if (!EndDocPrinter(printer)) {
    work->error = MakeError(L"finalize the print job", work->printer_name, GetLastError());
    abort_job();
    return;
  }

  work->job_id = job_id;
  work->bytes_written = bytes_written;
  ClosePrinter(printer);
}

void CompletePrint(napi_env env, napi_status status, void* data) {
  auto* work = static_cast<PrintWork*>(data);
  if (status != napi_ok && work->error.empty()) {
    work->error = L"The Windows spooler operation did not complete.";
  }

  if (!work->error.empty()) {
    napi_value message;
    napi_value error;
    napi_create_string_utf16(
        env,
        reinterpret_cast<const char16_t*>(work->error.c_str()),
        work->error.size(),
        &message);
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, work->deferred, error);
  } else {
    napi_value result;
    napi_value job_id;
    napi_value bytes_written;
    napi_create_object(env, &result);
    napi_create_uint32(env, work->job_id, &job_id);
    napi_create_uint32(env, work->bytes_written, &bytes_written);
    napi_set_named_property(env, result, "jobId", job_id);
    napi_set_named_property(env, result, "bytesWritten", bytes_written);
    napi_resolve_deferred(env, work->deferred, result);
  }

  napi_delete_async_work(env, work->async_work);
  delete work;
}

napi_value PrintRawReceipt(napi_env env, napi_callback_info info) {
  size_t argument_count = 3;
  napi_value arguments[3];
  if (napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr) != napi_ok ||
      argument_count != 3) {
    napi_throw_type_error(env, nullptr, "Expected printer name, receipt Buffer and document name.");
    return nullptr;
  }

  auto* work = new PrintWork();
  if (!ReadString(env, arguments[0], "printerName", &work->printer_name) ||
      !ReadString(env, arguments[2], "documentName", &work->document_name)) {
    delete work;
    return nullptr;
  }
  if (work->printer_name.empty() || work->document_name.empty()) {
    delete work;
    napi_throw_type_error(env, nullptr, "Printer name and document name must not be empty.");
    return nullptr;
  }

  bool is_buffer = false;
  if (napi_is_buffer(env, arguments[1], &is_buffer) != napi_ok || !is_buffer) {
    delete work;
    napi_throw_type_error(env, nullptr, "Receipt data must be a Buffer.");
    return nullptr;
  }

  void* buffer_data = nullptr;
  size_t buffer_length = 0;
  if (napi_get_buffer_info(env, arguments[1], &buffer_data, &buffer_length) != napi_ok ||
      buffer_length == 0 || buffer_length > 1024 * 1024) {
    delete work;
    napi_throw_range_error(env, nullptr, "Receipt data must contain 1 byte to 1MB.");
    return nullptr;
  }
  const auto* bytes = static_cast<const unsigned char*>(buffer_data);
  work->data.assign(bytes, bytes + buffer_length);

  napi_value promise;
  napi_value resource_name;
  if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
      napi_create_string_utf8(env, "Smart POS Windows spooler submission", NAPI_AUTO_LENGTH, &resource_name) != napi_ok ||
      napi_create_async_work(env, nullptr, resource_name, ExecutePrint, CompletePrint, work, &work->async_work) != napi_ok) {
    delete work;
    napi_throw_error(env, nullptr, "Could not queue the Windows spooler operation.");
    return nullptr;
  }
  if (napi_queue_async_work(env, work->async_work) != napi_ok) {
    napi_delete_async_work(env, work->async_work);
    delete work;
    napi_throw_error(env, nullptr, "Could not start the Windows spooler operation.");
    return nullptr;
  }
  return promise;
}

napi_value Initialize(napi_env env, napi_value exports) {
  napi_value function;
  if (napi_create_function(env, "printRawReceipt", NAPI_AUTO_LENGTH, PrintRawReceipt, nullptr, &function) != napi_ok ||
      napi_set_named_property(env, exports, "printRawReceipt", function) != napi_ok) {
    napi_throw_error(env, nullptr, "Could not initialize the Windows spooler binding.");
  }
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Initialize)
