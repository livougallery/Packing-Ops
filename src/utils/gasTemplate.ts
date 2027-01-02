// ============================================================================
// [AWAL BAGIAN YANG DIGANTI DI src/utils/gasTemplate.ts]
// Penambahan Tab Baru "Pola Nomor" (6 Kolom) & Deteksi Otomatis Jenis Nomor:
// 1. TAB BARU "Pola Nomor" (6 Kolom):
//    Jenis (Order / Resi) | Nama Pola | Awalan | Panjang | Format | Aktif (Ya / Tidak)
//    - Dibuat otomatis oleh ensureSheetsExist(ss) beserta isi awal pola Order & Resi nyata.
//    - Kolom Awalan, Panjang, dan Format diatur sebagai teks biasa (@) agar angka diawali 0
//      dan pola regex tidak berubah menjadi rumus/angka.
//    - Dibaca melalui aksi getPolaNomor (doGet & doPost) berdasarkan nama header.
// 2. PENULISAN BARIS "Data Packing" (5 Kolom):
//    - Kolom yang terdeteksi terisi nomor hasil scan, kolom satunya hanya terisi jika kode kedua
//      ikut discan atau baris sudah ada. Kolom yang tidak diketahui dibiarkan KOSONG ("") —
//      tidak pernah diisi "-" atau "N/A".
//    - Format teks biasa (@) diterapkan pada Kolom A & B sebelum menulis nilai agar nomor
//      diawali 0 (001234567890) atau 15+ digit tersimpan utuh sebagai teks.
// 3. TEMPLATE CSV BARU:
//    - downloadTemplateCsv mendukung 'pola_nomor' (Pola Nomor 6 kolom).
// ============================================================================

export const GOOGLE_APPS_SCRIPT_CODE = `/**
 * ============================================================================
 * PACKBUKTI - GOOGLE APPS SCRIPT BACKEND (WEB APP)
 * Sistem Rekam Video Bukti Packing E-Commerce Berbasis Scan Barcode
 * ============================================================================
 * [PENANDA PERUBAHAN UTAMA - v2026-12-v10]:
 * 1. Tab Google Sheet (8 Tab):
 *    - "Data Packing" (9 Kolom: Nomor Order, Nomor Resi, Nama Packer, Tanggal Packing, Jam Packing, Link Video, Perangkat, Product, Ceklis Produk)
 *    - "Data Pickup" (9 Kolom: Nomor Order, Nomor Resi, Jenis Pickup, Waktu Pickup, Tanggal Pickup, Jam Pickup, Nama Petugas, Perangkat, Link Bukti Pickup)
 *    - "Data Retur" (11 Kolom: Nomor Order, Nomor Resi, Kondisi, Catatan, Jumlah Foto, Link Foto, Link Video, Nama Petugas, Tanggal Retur, Jam Retur, Perangkat)
 *    - "Daftar Packer" (8 Kolom)
 *    - "Log Login" (5 Kolom)
 *    - "Log Kejadian" (6 Kolom)
 *    - "Pola Nomor" (6 Kolom: Jenis, Nama Pola, Awalan, Panjang, Format, Aktif)
 *    - "Daftar Perangkat" (3 Kolom)
 * 2. Struktur Folder Google Drive Terpadu (Tanpa Folder Retur Terpisah):
 *    - Root/DD/MM/YYYY/#<NomorOrder>/ (menyatu untuk Video Packing, Video Pickup Instant, Foto Retur & Video Retur)
 *    - Otomatis mencari folder #<NomorOrder> yang sudah ada (walau beda tanggal) agar file Pickup & Retur langsung masuk ke folder order yang sama.
 * 3. Penulisan Data Packing & Pickup: kolom yang tidak diketahui dibiarkan KOSONG ("") dan
 *    Kolom A & B selalu diformat sebagai teks biasa (@) agar angka diawali 0 atau
 *    15+ digit tersimpan utuh.
 * ============================================================================
 */

const GAS_SCHEMA_VERSION = "2026-12-v13";
const ROOT_DRIVE_FOLDER_ID = "1YBW-p8zSw0J8BpaWIY_1r8AvpqqC0ygl"; // Folder Google Drive Rekaman_Packing_ECommerce
const DEFAULT_ROOT_FOLDER_NAME = "Rekaman_Packing_ECommerce";

const TAB_DATA_PACKING = "Data Packing";
const TAB_DAFTAR_PACKER = "Daftar Packer";
const TAB_LOG_LOGIN = "Log Login";
const TAB_LOG_KEJADIAN = "Log Kejadian";
const TAB_POLA_NOMOR = "Pola Nomor";
const TAB_DAFTAR_PERANGKAT = "Daftar Perangkat";
const TAB_DATA_PICKUP = "Data Pickup";
const TAB_DATA_RETUR = "Data Retur";

const MAX_PIN_ATTEMPTS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000; // 15 menit (sesuai aturan A3)
const SESSION_DURATION_MS = 12 * 60 * 60 * 1000; // Maksimal 12 jam

function filterOrdersBySessionRole(allOrders, session) {
  if (session && session.peran === "Admin") {
    return allOrders;
  }
  const packerLower = String((session && session.nama) || "").trim().toLowerCase();
  return allOrders.filter(function(r) {
    const rowPacker = String(r.namaPacker || "").trim().toLowerCase();
    return rowPacker === packerLower;
  });
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) ? e.parameter.action : "status";
    const token = (e && e.parameter && e.parameter.token) ? e.parameter.token : "";
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureSheetsExist(ss);

    if (action === "getPackers") {
      // HANYA mengembalikan daftar nama packer aktif (PIN tidak pernah dikirim ke browser)
      const packers = getActivePackerNamesOnly(ss);
      return jsonResponse({ status: "ok", packers: packers, total: packers.length });
    }

    if (action === "getPolaNomor") {
      const patterns = readPolaNomorRows(ss);
      return jsonResponse({ status: "ok", patterns: patterns, total: patterns.length });
    }

    if (action === "getDevices" || action === "getDaftarPerangkat") {
      const devices = readDaftarPerangkatRows(ss);
      const activeDevices = devices.filter(function(d) { return d.aktif === "Ya"; });
      return jsonResponse({ status: "ok", devices: devices, activeDevices: activeDevices, total: activeDevices.length });
    }

    if (action === "getOrders" || action === "getDataPacking") {
      const auth = validateSessionToken(token, false);
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      const allOrders = readDataPackingRows(ss);
      const visibleOrders = filterOrdersBySessionRole(allOrders, auth.session);
      const patterns = readPolaNomorRows(ss);
      const devices = readDaftarPerangkatRows(ss);
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        packingColumns: 9,
        role: auth.session.peran,
        orders: visibleOrders,
        total: visibleOrders.length,
        patterns: patterns,
        devices: devices
      });
    }

    if (action === "getPickups") {
      const auth = validateSessionToken(token, false);
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        pickups: readDataPickupRows(ss)
      });
    }

    if (action === "getReturs") {
      const auth = validateSessionToken(token, false);
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        returs: readDataReturRows(ss)
      });
    }

    if (action === "exportDataPacking") {
      const auth = validateSessionToken(token, true); // Wajib Admin
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      const allOrders = readDataPackingRows(ss);
      return jsonResponse({ status: "ok", schemaVersion: GAS_SCHEMA_VERSION, orders: allOrders, total: allOrders.length });
    }

    if (action === "getLogKejadian" || action === "exportLogKejadian") {
      const auth = validateSessionToken(token, true); // Wajib Admin
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return jsonResponse({ status: "ok", logs: readLogKejadianRows(ss) });
    }

    if (action === "getLoginLogs") {
      const auth = validateSessionToken(token, true); // Wajib Admin
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return jsonResponse({ status: "ok", logs: readLoginLogRows(ss) });
    }

    return jsonResponse({
      status: "ok",
      service: "PackBukti Google Apps Script API",
      schemaVersion: GAS_SCHEMA_VERSION,
      packingColumns: 9,
      tabs: [
        TAB_DATA_PACKING,
        TAB_DATA_PICKUP,
        TAB_DATA_RETUR,
        TAB_DAFTAR_PACKER,
        TAB_LOG_LOGIN,
        TAB_LOG_KEJADIAN,
        TAB_POLA_NOMOR,
        TAB_DAFTAR_PERANGKAT
      ],
      timestamp: Utilities.formatDate(new Date(), "Asia/Jakarta", "dd/MM/yyyy HH:mm")
    });
  } catch (err) {
    return jsonResponse({ status: "error", message: err.toString() });
  }
}

function doPost(e) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureSheetsExist(ss);

    const payload = JSON.parse(e.postData.contents);
    const action = payload.action || "uploadRecording";
    const token = payload.token || "";

    if (action === "getPackers") {
      const packers = getActivePackerNamesOnly(ss);
      return jsonResponse({ status: "ok", packers: packers, total: packers.length });
    }

    if (action === "getPolaNomor") {
      const patterns = readPolaNomorRows(ss);
      return jsonResponse({ status: "ok", patterns: patterns, total: patterns.length });
    }

    if (action === "getDevices" || action === "getDaftarPerangkat") {
      const devices = readDaftarPerangkatRows(ss);
      const activeDevices = devices.filter(function(d) { return d.aktif === "Ya"; });
      return jsonResponse({ status: "ok", devices: devices, activeDevices: activeDevices, total: activeDevices.length });
    }

    if (action === "verifyPin") {
      return verifyPackerPinWithLockout(ss, payload.nama, payload.pin);
    }

    if (action === "registerPacker") {
      return registerPackerSelfService(ss, payload.nama, payload.pin);
    }

    if (action === "testConnection") {
      const auth = validateSessionToken(token, true); // Khusus Admin
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      const folder = getOrCreateRootFolder(
        payload.driveRootFolderName || "",
        payload.driveRootFolderId || ""
      );
      var activeEmail = "";
      try {
        activeEmail = Session.getEffectiveUser().getEmail() || "";
      } catch (e) {}
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        packingColumns: 9,
        tabs: [
          TAB_DATA_PACKING,
          TAB_DATA_PICKUP,
          TAB_DATA_RETUR,
          TAB_DAFTAR_PACKER,
          TAB_LOG_LOGIN,
          TAB_LOG_KEJADIAN,
          TAB_POLA_NOMOR,
          TAB_DAFTAR_PERANGKAT
        ],
        message: "Koneksi Google Sheet (Data Packing 9 Kolom, Data Pickup, Data Retur, Daftar Perangkat, Daftar Packer, Pola Nomor) & Google Drive berhasil!",
        folderName: folder.getName(),
        folderId: folder.getId(),
        folderUrl: folder.getUrl(),
        scriptAccountEmail: activeEmail,
        spreadsheetName: ss.getName()
      });
    }

    if (action === "getDataPacking" || action === "getOrders") {
      const auth = validateSessionToken(token, false);
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      const allOrders = readDataPackingRows(ss);
      const visibleOrders = filterOrdersBySessionRole(allOrders, auth.session);
      const patterns = readPolaNomorRows(ss);
      const devices = readDaftarPerangkatRows(ss);
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        packingColumns: 9,
        role: auth.session.peran,
        orders: visibleOrders,
        total: visibleOrders.length,
        patterns: patterns,
        devices: devices
      });
    }

    if (action === "exportDataPacking") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      const allOrders = readDataPackingRows(ss);
      return jsonResponse({ status: "ok", orders: allOrders, total: allOrders.length });
    }

    // [PENAMBAHAN & PENONAKTIFAN PERANGKAT - WAJIB ADMIN DENGAN TOKEN VALID]
    if (action === "adminAddDevice") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return addDeviceByAdmin(ss, auth.session.nama, payload.namaPerangkat);
    }

    if (action === "adminDeactivateDevice") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return deactivateDeviceByAdmin(ss, auth.session.nama, payload.namaPerangkat);
    }

    // [KELOLA ANGGOTA & PIN - WAJIB ADMIN DENGAN TOKEN VALID]
    if (action === "adminGetPackerRoles") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      // BUKTI PIN TIDAK IKUT DALAM DATA DAFTAR ANGGOTA:
      // getPackerRolesWithoutPin hanya mengembalikan nama, peran, status, tanggalDitambahkan, gagalBerturut, terkunciSampai
      return jsonResponse({
        status: "ok",
        packers: getPackerRolesWithoutPin(ss),
        logKejadian: readLogKejadianRows(ss)
      });
    }

    if (action === "adminAddPacker") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return addPackerByAdmin(ss, auth.session.nama, payload.nama, payload.pin, payload.peran);
    }

    if (action === "adminGetPackerPin") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return getPackerPinForAdminDetail(ss, auth.session.nama, payload.nama);
    }

    if (action === "adminUpdatePackerPin") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return updatePackerPinByAdmin(ss, auth.session.nama, payload.nama, payload.pin);
    }

    if (action === "adminUpdatePacker") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return updatePackerRoleOrStatus(ss, auth.session.nama, payload.nama, payload.peran, payload.status);
    }

    if (action === "adminUnlockPacker") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return unlockPackerAccount(ss, payload.nama);
    }

    if (action === "adminDeletePacker") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      return deleteInactivePackerAccount(ss, auth.session.nama, payload.nama);
    }

    if (action === "adminModifyDataPacking" || action === "getLogKejadian" || action === "exportLogKejadian") {
      const auth = validateSessionToken(token, true); // WAJIB ADMIN
      if (!auth.valid) {
        return jsonResponse({ status: "forbidden", message: auth.message });
      }
      if (action === "getLogKejadian" || action === "exportLogKejadian") {
        return jsonResponse({ status: "ok", logs: readLogKejadianRows(ss) });
      }
      return jsonResponse({ status: "ok", message: "Akses admin terverifikasi" });
    }

    if (action === "logEvent") {
      const auth = validateSessionToken(token, false);
      const actorName = (auth.valid && auth.session) ? auth.session.nama : (payload.namaPacker || "Packer");
      writeLogKejadian(
        ss,
        actorName,
        payload.jenis || "Batal rekaman",
        payload.nomorOrder || "-",
        payload.nomorResi || "-",
        payload.keterangan || "-"
      );
      return jsonResponse({ status: "ok", message: "Log kejadian tercatat" });
    }

    // [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Action uploadProfilePhoto]
    if (action === "uploadProfilePhoto") {
      const auth = validateSessionToken(token, false);
      if (!auth.valid || !auth.session) {
        return jsonResponse({ status: "forbidden", message: auth.message || "Sesi tidak valid. Silakan login kembali." });
      }
      // Packer dan Admin hanya bisa mengubah foto profilnya sendiri (auth.session.nama)
      return updateOwnProfilePhotoInDriveAndSheet(
        ss,
        auth.session.nama,
        payload.imageDataUrl || payload.imageBase64 || "",
        payload.driveRootFolderName || "",
        payload.driveRootFolderId || ""
      );
    }
    // [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Action uploadProfilePhoto]

    // [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Dukungan Upload Resumable Google Drive untuk Video Panjang (Hingga 10 Menit)]
    if (action === "initResumableDriveUpload") {
      const metaInit = payload.metadata || {};
      const mimeInit = String(payload.mimeType || "video/mp4").split(";")[0].trim() || "video/mp4";
      const totalBytesInit = Number(payload.totalBytes || 0);
      const initCategoryFolder = String(metaInit.categoryFolder || "Proses Kirim").trim() || "Proses Kirim";
      let initNomorOrder = String(metaInit.nomorOrder || "").trim();
      let initNomorResi = String(metaInit.nomorResi || metaInit.scannedCode || "").trim();
      if (initNomorOrder === "-") initNomorOrder = "";
      if (initNomorResi === "-") initNomorResi = "";
      const initLookup = lookupOrderAndPackingDateInGas(ss, initNomorOrder, initNomorResi);
      if (!initNomorOrder && initLookup.nomorOrder) {
        initNomorOrder = initLookup.nomorOrder;
      }
      if (!initNomorResi && initLookup.nomorResi) {
        initNomorResi = initLookup.nomorResi;
      }
      const initPreferredDate =
        initCategoryFolder === "Retur"
          ? (metaInit.dateFolder || Utilities.formatDate(new Date(), "Asia/Jakarta", "dd/MM/yyyy"))
          : (metaInit.dateFolder || initLookup.tanggalPacking || "");
      const rootFolderInit = getOrCreateRootFolder(
        metaInit.driveRootFolderName || "",
        metaInit.driveRootFolderId || ""
      );
      const resolvedInitFolder = resolveUnifiedOrderFolderInGas(
        rootFolderInit,
        initPreferredDate,
        initNomorOrder,
        initNomorResi,
        metaInit.orderFolderName || "",
        initCategoryFolder
      );
      const dateFolderNameInit = resolvedInitFolder.dateFolderName;
      const categoryFolderNameInit = resolvedInitFolder.categoryFolderName;
      const orderFolderNameInit = resolvedInitFolder.orderFolderName;
      const orderFolderInit = resolvedInitFolder.orderFolder;

      const driveInitResp = UrlFetchApp.fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable", {
        method: "post",
        contentType: "application/json; charset=UTF-8",
        headers: {
          Authorization: "Bearer " + ScriptApp.getOAuthToken(),
          "X-Upload-Content-Type": mimeInit,
          "X-Upload-Content-Length": String(totalBytesInit > 0 ? totalBytesInit : 0)
        },
        payload: JSON.stringify({
          name: metaInit.fileName || (sanitizeOrderCodeForFileInGas(metaInit.nomorOrder || metaInit.nomorResi || metaInit.scannedCode, "TANPA-ORDER") + "_PACKING_" + sanitizePicForFileInGas(metaInit.namaPacker, "Packer") + ".mp4"),
          mimeType: mimeInit,
          parents: [orderFolderInit.getId()]
        }),
        muteHttpExceptions: true
      });

      const respHeaders = driveInitResp.getAllHeaders();
      const uploadUrl = respHeaders["Location"] || respHeaders["location"] || "";
      if (!uploadUrl) {
        return jsonResponse({
          status: "error",
          message: "Gagal membuat sesi upload resumable Google Drive (kode " + driveInitResp.getResponseCode() + ")."
        });
      }

      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        uploadUrl: uploadUrl,
        folderPath: "/" + rootFolderInit.getName() + "/" + dateFolderNameInit + "/" + categoryFolderNameInit + "/" + orderFolderNameInit + "/"
      });
    }

    if (action === "finalizeUploadedDriveFile") {
      const metaFin = payload.metadata || {};
      const finalFileId = String(payload.fileId || "").trim();
      if (finalFileId) {
        ensureDriveFileAccessibleInGas(finalFileId, ss);
      }
      const finalFileUrl = String(payload.fileUrl || (finalFileId ? ("https://drive.google.com/file/d/" + finalFileId + "/view?usp=drivesdk") : "")).trim();
      const finalFolderPath = String(payload.folderPath || metaFin.driveFolderPath || "");

      if (metaFin.awaitingTypeSelection) {
        return jsonResponse({
          status: "ok",
          schemaVersion: GAS_SCHEMA_VERSION,
          fileId: finalFileId,
          fileUrl: finalFileUrl,
          folderPath: finalFolderPath,
          updatedOrderRows: 0,
          appendedNewRow: false,
          awaitingTypeSelection: true
        });
      }

      const finWrite = writeToDataPackingSheet(ss, metaFin, finalFileUrl);
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        fileId: finalFileId,
        fileUrl: finalFileUrl,
        folderPath: finalFolderPath,
        updatedOrderRows: finWrite.updatedRows,
        appendedNewRow: finWrite.appendedNewRow,
        previousVideoUrl: finWrite.previousVideoUrl || ""
      });
    }
    // [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Dukungan Upload Resumable Google Drive]

    if (action === "recordScanStarted" || action === "updateDataPackingProduct") {
      const scanMeta = payload.scanMetadata || payload.metadata || {};
      const scanWrite = writeToDataPackingSheet(ss, scanMeta, "");
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        action: action,
        updatedOrderRows: scanWrite.updatedRows,
        appendedNewRow: scanWrite.appendedNewRow
      });
    }

    if (action === "classifyDataPacking") {
      const clsData = payload.classifyData || {};
      const clsWrite = writeToDataPackingSheet(ss, clsData, clsData.linkVideo || "");
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        action: "classifyDataPacking",
        updatedOrderRows: clsWrite.updatedRows,
        appendedNewRow: clsWrite.appendedNewRow
      });
    }

    if (action === "getPickups") {
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        pickups: readDataPickupRows(ss)
      });
    }

    if (action === "getReturs") {
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        returs: readDataReturRows(ss)
      });
    }

    if (action === "recordPickup") {
      const pData = payload.pickupData || {};
      return recordPickupToSheetAndDrive(ss, pData);
    }

    if (action === "recordRetur") {
      const rData = payload.returData || {};
      return recordReturToSheetAndDrive(ss, rData);
    }

    if (action === "savePancakeConfig") {
      const pCfg = payload.pancakeConfig || {};
      const props = PropertiesService.getScriptProperties();
      props.setProperty("PACKBUKTI_PANCAKE_CONFIG", JSON.stringify({
        connected: Boolean(pCfg.connected),
        shopId: String(pCfg.shopId || "").trim(),
        shopName: String(pCfg.shopName || "").trim(),
        apiKey: String(pCfg.apiKey || "").trim(),
        autoLookupOnScan: pCfg.autoLookupOnScan !== false,
        updatedAt: new Date().toISOString()
      }));
      return jsonResponse({ status: "ok", schemaVersion: GAS_SCHEMA_VERSION });
    }

    if (action === "getPancakeConfig") {
      const props = PropertiesService.getScriptProperties();
      const rawCfg = props.getProperty("PACKBUKTI_PANCAKE_CONFIG") || "";
      let parsedCfg = null;
      if (rawCfg) {
        try {
          parsedCfg = JSON.parse(rawCfg);
        } catch (e) {
          parsedCfg = null;
        }
      }
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        pancakeConfig: parsedCfg
      });
    }

    if (action === "clearPancakeConfig") {
      const props = PropertiesService.getScriptProperties();
      props.deleteProperty("PACKBUKTI_PANCAKE_CONFIG");
      return jsonResponse({ status: "ok", schemaVersion: GAS_SCHEMA_VERSION });
    }

    if (action !== "uploadRecording" && action !== "upload") {
      return jsonResponse({
        status: "error",
        message: "Action tidak dikenali oleh versi Google Apps Script ini: " + action
      });
    }

    // Upload dari antrean tertunda tetap berjalan dan TIDAK bergantung pada masa berlaku token
    const meta = payload.metadata || {};
    const base64Video = payload.videoBase64 || "";
    const mimeType = String(payload.mimeType || "video/mp4").split(";")[0].trim() || "video/mp4";

    let fileUrl = meta.driveFileUrl || "";
    let fileId = "";

    const rootFolder = getOrCreateRootFolder(
      meta.driveRootFolderName || "",
      meta.driveRootFolderId || ""
    );
    const resolvedPackFolder = resolveUnifiedOrderFolderInGas(
      rootFolder,
      meta.dateFolder || "",
      meta.nomorOrder || "",
      meta.nomorResi || meta.scannedCode || "",
      meta.orderFolderName || "",
      "Proses Kirim"
    );
    const dateFolderName = resolvedPackFolder.dateFolderName;
    const categoryFolderName = resolvedPackFolder.categoryFolderName;
    const orderFolderName = resolvedPackFolder.orderFolderName;
    const orderFolder = resolvedPackFolder.orderFolder;

    if (base64Video && base64Video.length > 0) {
      const decodedBytes = safeBase64DecodeInGas(base64Video);
      if (decodedBytes && decodedBytes.length > 0) {
        const defaultPackingFileName = sanitizeOrderCodeForFileInGas(meta.nomorOrder || meta.nomorResi || meta.scannedCode, "TANPA-ORDER") + "_PACKING_" + sanitizePicForFileInGas(meta.namaPacker, "Packer") + ".mp4";
        const blob = Utilities.newBlob(decodedBytes, mimeType, meta.fileName || defaultPackingFileName);
        const driveFile = orderFolder.createFile(blob);
        ensureDriveFileAccessibleInGas(driveFile, ss);
        fileId = driveFile.getId();
        fileUrl = driveFile.getUrl();
      } else if (!fileUrl) {
        fileUrl = orderFolder.getUrl();
      }
    } else if (!fileUrl) {
      fileUrl = orderFolder.getUrl();
    }

    // Jika jenis nomor "tidak dikenal" dan masih menunggu pilihan jenis nomor ("awaitingTypeSelection"),
    // video tetap diunggah ke Drive dan baris Data Packing ditahan dengan status "Menunggu jenis nomor"
    // sampai packer memilih "Nomor Order" atau "Nomor Resi".
    if (meta.awaitingTypeSelection) {
      return jsonResponse({
        status: "ok",
        schemaVersion: GAS_SCHEMA_VERSION,
        fileId: fileId,
        fileUrl: fileUrl,
        folderPath: "/" + rootFolder.getName() + "/" + dateFolderName + "/" + categoryFolderName + "/" + orderFolderName + "/",
        updatedOrderRows: 0,
        appendedNewRow: false,
        awaitingTypeSelection: true
      });
    }

    const writeResult = writeToDataPackingSheet(ss, meta, fileUrl);

    return jsonResponse({
      status: "ok",
      schemaVersion: GAS_SCHEMA_VERSION,
      packingColumns: 9,
      fileId: fileId,
      fileUrl: fileUrl,
      folderPath: "/" + rootFolder.getName() + "/" + dateFolderName + "/" + categoryFolderName + "/" + orderFolderName + "/",
      updatedOrderRows: writeResult.updatedRows,
      appendedNewRow: writeResult.appendedNewRow,
      previousVideoUrl: writeResult.previousVideoUrl || ""
    });

  } catch (err) {
    return jsonResponse({
      status: "error",
      message: err.toString()
    });
  }
}

/**
 * PEMERIKSAAN TOKEN SESI & PERAN DI SETIAP PERMINTAAN SERVER
 */
function validateSessionToken(token, requireAdmin) {
  var cleanToken = String(token || "").trim();
  if (!cleanToken) {
    return {
      valid: false,
      forbidden: true,
      message: requireAdmin ? "Akses khusus admin" : "Token sesi diperlukan. Silakan login kembali."
    };
  }

  var props = PropertiesService.getScriptProperties();
  var rawSession = props.getProperty("SESSION_" + cleanToken);
  if (!rawSession) {
    return {
      valid: false,
      forbidden: true,
      message: requireAdmin ? "Akses khusus admin" : "Sesi tidak ditemukan atau sudah berakhir."
    };
  }

  var session = JSON.parse(rawSession);
  if (!session.expiresAt || session.expiresAt <= Date.now()) {
    props.deleteProperty("SESSION_" + cleanToken);
    return {
      valid: false,
      forbidden: true,
      message: "Sesi telah berakhir (maksimal 12 jam). Silakan login ulang."
    };
  }

  var normalizedRole = String(session.peran || "").trim().toLowerCase() === "admin" ? "Admin" : "Packer";
  session.peran = normalizedRole;

  if (requireAdmin && normalizedRole !== "Admin") {
    return {
      valid: false,
      forbidden: true,
      message: "Akses khusus admin"
    };
  }

  return {
    valid: true,
    session: session
  };
}

function findLastNonEmptyHeaderColumnInGas(sheet, minScanCols) {
  var maxScan = Math.max(minScanCols || 1, sheet.getLastColumn(), 1);
  var headerRow = sheet.getRange(1, 1, 1, maxScan).getDisplayValues()[0];
  var lastNonEmpty = 0;
  for (var i = 0; i < headerRow.length; i++) {
    if (String(headerRow[i] || "").trim() !== "") {
      lastNonEmpty = i + 1;
    }
  }
  return lastNonEmpty;
}

/**
 * PENGATURAN ZONA WAKTU ASIA/JAKARTA (WIB) DAN STRUKTUR BAKU 8 TAB SHEET
 * (Termasuk Data Packing 9 Kolom, Data Pickup 9 Kolom, Data Retur 11 Kolom, Pola Nomor 6 Kolom)
 */
function ensureSheetsExist(ss) {
  try {
    if (ss.getSpreadsheetLocale() !== "id_ID") {
      ss.setSpreadsheetLocale("id_ID");
    }
    if (ss.getSpreadsheetTimeZone() !== "Asia/Jakarta") {
      ss.setSpreadsheetTimeZone("Asia/Jakarta");
    }
  } catch (e) {}

  // [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Tab "Data Packing" 9 Kolom (Tambahan Product & Ceklis Produk)]
  // 1. Tab Utama "Data Packing" (9 Kolom: Nomor Order, Nomor Resi, Nama Packer, Tanggal Packing, Jam Packing, Link Video, Perangkat, Product, Ceklis Produk)
  let sheetPacking = ss.getSheetByName(TAB_DATA_PACKING);
  if (!sheetPacking) {
    sheetPacking = ss.insertSheet(TAB_DATA_PACKING);
    const headersPacking = [
      "Nomor Order",
      "Nomor Resi",
      "Nama Packer",
      "Tanggal Packing",
      "Jam Packing",
      "Link Video",
      "Perangkat",
      "Product",
      "Ceklis Produk"
    ];
    sheetPacking.getRange(1, 1, 1, headersPacking.length).setValues([headersPacking])
      .setFontWeight("bold")
      .setBackground("#0f172a")
      .setFontColor("#ffffff");
    sheetPacking.setFrozenRows(1);
  } else {
    // Jika Sheet sudah punya data lama (6 atau 7 kolom), sisipkan kolom yang belum ada secara otomatis tepat setelah header terisi terakhir
    let firstRow = sheetPacking.getRange(1, 1, 1, Math.max(9, sheetPacking.getLastColumn())).getValues()[0];
    let colTanggal = findColumnIndexByHeader(firstRow, ["tanggal packing", "tgl packing", "tanggal"]);
    let colJam = findColumnIndexByHeader(firstRow, ["jam packing", "waktu packing", "jam"]);
    if (colJam === -1) {
      const insertAfterCol = colTanggal > 0 ? colTanggal : 4;
      sheetPacking.insertColumnAfter(insertAfterCol);
      const jamColIndex = insertAfterCol + 1;
      sheetPacking.getRange(1, jamColIndex).setValue("Jam Packing")
        .setFontWeight("bold")
        .setBackground("#0f172a")
        .setFontColor("#ffffff");
      sheetPacking.getRange(2, jamColIndex, Math.max(1, sheetPacking.getMaxRows() - 1), 1).setNumberFormat("HH:mm");
      firstRow = sheetPacking.getRange(1, 1, 1, Math.max(9, sheetPacking.getLastColumn())).getValues()[0];
    }
    const colPerangkat = findColumnIndexByHeader(firstRow, ["perangkat", "nama perangkat", "device"]);
    if (colPerangkat === -1) {
      const nextCol = findLastNonEmptyHeaderColumnInGas(sheetPacking, 9) + 1;
      sheetPacking.getRange(1, nextCol).setValue("Perangkat")
        .setFontWeight("bold")
        .setBackground("#0f172a")
        .setFontColor("#ffffff");
      firstRow = sheetPacking.getRange(1, 1, 1, Math.max(9, sheetPacking.getLastColumn())).getValues()[0];
    }
    const colProductInit = findColumnIndexByHeader(firstRow, ["product", "produk", "nama produk"]);
    if (colProductInit === -1) {
      const nextColProd = findLastNonEmptyHeaderColumnInGas(sheetPacking, 9) + 1;
      sheetPacking.getRange(1, nextColProd).setValue("Product")
        .setFontWeight("bold")
        .setBackground("#0f172a")
        .setFontColor("#ffffff");
      firstRow = sheetPacking.getRange(1, 1, 1, Math.max(9, sheetPacking.getLastColumn())).getValues()[0];
    }
    const colCeklisInit = findColumnIndexByHeader(firstRow, ["ceklis produk", "ceklis", "checklist"]);
    if (colCeklisInit === -1) {
      const nextColCeklis = findLastNonEmptyHeaderColumnInGas(sheetPacking, 9) + 1;
      sheetPacking.getRange(1, nextColCeklis).setValue("Ceklis Produk")
        .setFontWeight("bold")
        .setBackground("#0f172a")
        .setFontColor("#ffffff");
    }
    // Bersihkan kolom header duplikat kosong (mis. Product / Ceklis Produk yang sempat terduplikasi di H:K)
    try {
      const refreshedHeaders = sheetPacking.getRange(1, 1, 1, Math.max(9, sheetPacking.getLastColumn())).getDisplayValues()[0];
      const seenHeaders = {};
      const dupColsToDelete = [];
      for (let hi = 0; hi < refreshedHeaders.length; hi++) {
        const keyH = String(refreshedHeaders[hi] || "").trim().toLowerCase();
        if (!keyH) continue;
        if (seenHeaders[keyH]) {
          dupColsToDelete.push(hi + 1);
        } else {
          seenHeaders[keyH] = hi + 1;
        }
      }
      for (let di = dupColsToDelete.length - 1; di >= 0; di--) {
        const colIdxDel = dupColsToDelete[di];
        const lastRowCheck = sheetPacking.getLastRow();
        let hasAnyData = false;
        if (lastRowCheck > 1) {
          const colVals = sheetPacking.getRange(2, colIdxDel, lastRowCheck - 1, 1).getDisplayValues();
          for (let ri = 0; ri < colVals.length; ri++) {
            if (String(colVals[ri][0] || "").trim() !== "") {
              hasAnyData = true;
              break;
            }
          }
        }
        if (!hasAnyData) {
          sheetPacking.deleteColumn(colIdxDel);
        }
      }
    } catch (e) {}
    const lastActiveHeaderCol = Math.max(9, findLastNonEmptyHeaderColumnInGas(sheetPacking, 9));
    sheetPacking.getRange(1, 1, 1, lastActiveHeaderCol)
      .setFontWeight("bold")
      .setBackground("#0f172a")
      .setFontColor("#ffffff");
    sheetPacking.setFrozenRows(1);
  }
  setupDataPackingFormatting(sheetPacking);
  // [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Tab "Data Packing" 9 Kolom]

  // [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Tab "Daftar Packer" 8 Kolom (Kolom ke-8: "Foto Profil")]
  // 2. Tab "Daftar Packer" (8 Kolom Baku: Nama Packer, PIN, Peran, Status, Tanggal Ditambahkan, Gagal Berturut, Terkunci Sampai, Foto Profil)
  let sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
  if (!sheetPacker) {
    sheetPacker = ss.insertSheet(TAB_DAFTAR_PACKER);
    const headersPacker = [
      "Nama Packer",
      "PIN",
      "Peran",
      "Status",
      "Tanggal Ditambahkan",
      "Gagal Berturut",
      "Terkunci Sampai",
      "Foto Profil"
    ];
    sheetPacker.getRange(1, 1, 1, headersPacker.length).setValues([headersPacker])
      .setFontWeight("bold")
      .setBackground("#1e293b")
      .setFontColor("#f8fafc");
    sheetPacker.setFrozenRows(1);
    sheetPacker.getRange("B:B").setNumberFormat("@");

    const nowWib = Utilities.formatDate(new Date(), "Asia/Jakarta", "dd/MM/yyyy HH:mm");
    sheetPacker.getRange(2, 1, 3, 8).setValues([
      ["Andi", "112233", "Admin", "Aktif", nowWib, 0, "", ""],
      ["Budi", "012345", "Packer", "Aktif", nowWib, 0, "", ""],
      ["Siti", "445566", "Packer", "Aktif", nowWib, 0, "", ""]
    ]);

    try {
      const protection = sheetPacker.protect().setDescription("Hanya Admin yang dapat mengubah Daftar Packer, PIN & Peran");
      protection.setWarningOnly(false);
    } catch (e) {}
  } else {
    // Pastikan kolom ke-8 "Foto Profil" ada jika sheet lama baru 7 kolom
    const firstRowPacker = sheetPacker.getRange(1, 1, 1, Math.max(8, sheetPacker.getLastColumn())).getValues()[0];
    const colFotoProfil = findColumnIndexByHeader(firstRowPacker, ["foto profil", "foto", "avatar"]);
    if (colFotoProfil === -1) {
      sheetPacker.getRange(1, 8).setValue("Foto Profil")
        .setFontWeight("bold")
        .setBackground("#1e293b")
        .setFontColor("#f8fafc");
    }
  }
  // [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Tab "Daftar Packer" 8 Kolom]

  // 3. Tab "Log Login" (5 Kolom Baku: Tanggal, Jam, Nama Packer, Peran, Hasil)
  let sheetLog = ss.getSheetByName(TAB_LOG_LOGIN);
  if (!sheetLog) {
    sheetLog = ss.insertSheet(TAB_LOG_LOGIN);
    const headersLog = [
      "Tanggal",
      "Jam",
      "Nama Packer",
      "Peran",
      "Hasil"
    ];
    sheetLog.getRange(1, 1, 1, headersLog.length).setValues([headersLog])
      .setFontWeight("bold")
      .setBackground("#1e293b")
      .setFontColor("#f8fafc");
    sheetLog.setFrozenRows(1);
    sheetLog.getRange("A:A").setNumberFormat("dd/mm/yyyy");
  }

  // 4. Tab "Log Kejadian" (6 Kolom: Waktu, Nama Packer, Jenis, Nomor Order, Nomor Resi, Keterangan)
  let sheetKejadian = ss.getSheetByName(TAB_LOG_KEJADIAN);
  if (!sheetKejadian) {
    sheetKejadian = ss.insertSheet(TAB_LOG_KEJADIAN);
    const headersKejadian = [
      "Waktu",
      "Nama Packer",
      "Jenis",
      "Nomor Order",
      "Nomor Resi",
      "Keterangan"
    ];
    sheetKejadian.getRange(1, 1, 1, headersKejadian.length).setValues([headersKejadian])
      .setFontWeight("bold")
      .setBackground("#1e293b")
      .setFontColor("#f8fafc");
    sheetKejadian.setFrozenRows(1);
  }

  // 5. Tab "Pola Nomor" (6 Kolom: Jenis, Nama Pola, Awalan, Panjang, Format, Aktif)
  let sheetPola = ss.getSheetByName(TAB_POLA_NOMOR);
  if (!sheetPola) {
    sheetPola = ss.insertSheet(TAB_POLA_NOMOR);
    const headersPola = [
      "Jenis",
      "Nama Pola",
      "Awalan",
      "Panjang",
      "Format",
      "Aktif"
    ];
    sheetPola.getRange(1, 1, 1, headersPola.length).setValues([headersPola])
      .setFontWeight("bold")
      .setBackground("#1e293b")
      .setFontColor("#f8fafc");
    sheetPola.setFrozenRows(1);
    sheetPola.getRange("C:E").setNumberFormat("@");

    const seedPolaRows = [
      ["Order", "Order Shopee (Instant/Sameday & Pesanan Shopee)", "", "12-16", "^\\\\d{6}(?=.*[A-Za-z])[A-Za-z0-9]{6,10}$", "Ya"],
      ["Order", "TikTok Shop Order ID", "5", "18", "^5\\\\d{17}$", "Ya"],
      ["Resi", "Resi Shopee Xpress (SPX + Kode Negara)", "SPX", "10-22", "^SPX[A-Za-z]{2}\\\\d+[A-Za-z]?$", "Ya"],
      ["Resi", "Resi J&T / Shopee / TikTok (JP, JT, JX)", "JP, JT, JX", "10-18", "^J[PTX]\\\\d+[A-Za-z]?$", "Ya"],
      ["Resi", "Resi JNE (JNAP-)", "JNAP-", "10-20", "^JNAP-[A-Za-z0-9-]+$", "Ya"],
      ["Resi", "Resi SiCepat (SCP-)", "SCP-", "10-20", "^SCP-[A-Za-z0-9-]+$", "Ya"],
      ["Resi", "Resi AnterAja (ANTERAJA-)", "ANTERAJA-", "12-22", "^ANTERAJA-[A-Za-z0-9-]+$", "Ya"],
      ["Resi", "Resi Instant Grab Shopee (IN-)", "IN-", "10-36", "^IN-\\\\d+-[A-Za-z0-9-]+$", "Ya"],
      ["Resi", "Resi Instant Grab TikTok (SD-)", "SD-", "10-36", "^SD-\\\\d+-[A-Za-z0-9-]+$", "Ya"],
      ["Resi", "Resi Sameday Blitz-ID (BEMAWB)", "BEMAWB", "10-36", "^BEMAWB-?[A-Za-z0-9-]*\\\\d[A-Za-z0-9-]*$", "Ya"],
      ["Resi", "Resi Sameday Anteraja Sameday (TSA)", "TSA", "10-36", "^TSA-?[A-Za-z0-9-]*\\\\d[A-Za-z0-9-]*$", "Ya"],
      ["Resi", "Resi Instant Shopee (34...)", "34", "13-22", "^34\\\\d{11,20}$", "Ya"],
      ["Resi", "Resi Instant Gojek (GK)", "GK", "10-32", "^GK-?[A-Za-z0-9-]*\\\\d[A-Za-z0-9-]*$", "Ya"],
      ["Resi", "Resi Diawali Huruf Lain (Reguler)", "", "8-35", "^[A-Za-z][A-Za-z0-9-]*\\\\d[A-Za-z0-9-]*$", "Ya"]
    ];
    sheetPola.getRange(2, 1, seedPolaRows.length, 6).setValues(seedPolaRows);
  }

  // 6. [BARU] Tab "Daftar Perangkat" (3 Kolom: Nama Perangkat, Aktif, Tanggal Ditambahkan)
  let sheetPerangkat = ss.getSheetByName(TAB_DAFTAR_PERANGKAT);
  if (!sheetPerangkat) {
    sheetPerangkat = ss.insertSheet(TAB_DAFTAR_PERANGKAT);
    const headersPerangkat = [
      "Nama Perangkat",
      "Aktif",
      "Tanggal Ditambahkan"
    ];
    sheetPerangkat.getRange(1, 1, 1, headersPerangkat.length).setValues([headersPerangkat])
      .setFontWeight("bold")
      .setBackground("#1e293b")
      .setFontColor("#f8fafc");
    sheetPerangkat.setFrozenRows(1);
    sheetPerangkat.getRange("A:A").setNumberFormat("@");

    const tglHariIni = Utilities.formatDate(new Date(), "Asia/Jakarta", "dd/MM/yyyy");
    sheetPerangkat.getRange(2, 1, 1, 3).setValues([
      ["HP-Gudang-01", "Ya", tglHariIni]
    ]);
  }

  // 7. Tab "Data Pickup" (9 Kolom: Nomor Order, Nomor Resi, Jenis Pickup, Waktu Pickup, Tanggal Pickup, Jam Pickup, Nama Petugas, Perangkat, Link Bukti Pickup)
  const headersPickup = [
    "Nomor Order",
    "Nomor Resi",
    "Jenis Pickup",
    "Waktu Pickup",
    "Tanggal Pickup",
    "Jam Pickup",
    "Nama Petugas",
    "Perangkat",
    "Link Bukti Pickup"
  ];
  let sheetPickup = ss.getSheetByName(TAB_DATA_PICKUP);
  if (!sheetPickup) {
    sheetPickup = ss.insertSheet(TAB_DATA_PICKUP);
    sheetPickup.getRange(1, 1, 1, headersPickup.length).setValues([headersPickup])
      .setFontWeight("bold")
      .setBackground("#0f172a")
      .setFontColor("#ffffff");
    sheetPickup.setFrozenRows(1);
    sheetPickup.getRange("A:B").setNumberFormat("@");
  } else {
    let existingPickupHeaders = sheetPickup.getRange(1, 1, 1, Math.max(9, sheetPickup.getLastColumn())).getValues()[0];
    for (let hi = 0; hi < headersPickup.length; hi++) {
      const label = headersPickup[hi];
      const aliases = label === "Link Bukti Pickup" ? ["link bukti pickup", "link video", "bukti pickup"] : [label.toLowerCase()];
      if (findColumnIndexByHeader(existingPickupHeaders, aliases) === -1) {
        const nextCol = findLastNonEmptyHeaderColumnInGas(sheetPickup, 9) + 1;
        sheetPickup.getRange(1, nextCol).setValue(label)
          .setFontWeight("bold")
          .setBackground("#0f172a")
          .setFontColor("#ffffff");
        existingPickupHeaders = sheetPickup.getRange(1, 1, 1, Math.max(9, sheetPickup.getLastColumn())).getValues()[0];
      }
    }
    sheetPickup.setFrozenRows(1);
    sheetPickup.getRange("A:B").setNumberFormat("@");
  }

  // 8. Tab "Data Retur" (11 Kolom: Nomor Order, Nomor Resi, Kondisi, Catatan, Jumlah Foto, Link Foto, Link Video, Nama Petugas, Tanggal Retur, Jam Retur, Perangkat)
  const headersRetur = [
    "Nomor Order",
    "Nomor Resi",
    "Kondisi",
    "Catatan",
    "Jumlah Foto",
    "Link Foto",
    "Link Video",
    "Nama Petugas",
    "Tanggal Retur",
    "Jam Retur",
    "Perangkat"
  ];
  let sheetRetur = ss.getSheetByName(TAB_DATA_RETUR);
  if (!sheetRetur) {
    sheetRetur = ss.insertSheet(TAB_DATA_RETUR);
    sheetRetur.getRange(1, 1, 1, headersRetur.length).setValues([headersRetur])
      .setFontWeight("bold")
      .setBackground("#0f172a")
      .setFontColor("#ffffff");
    sheetRetur.setFrozenRows(1);
    sheetRetur.getRange("A:B").setNumberFormat("@");
  } else {
    let existingReturHeaders = sheetRetur.getRange(1, 1, 1, Math.max(11, sheetRetur.getLastColumn())).getValues()[0];
    for (let ri = 0; ri < headersRetur.length; ri++) {
      const rLabel = headersRetur[ri];
      if (findColumnIndexByHeader(existingReturHeaders, [rLabel.toLowerCase()]) === -1) {
        const nextRCol = findLastNonEmptyHeaderColumnInGas(sheetRetur, 11) + 1;
        sheetRetur.getRange(1, nextRCol).setValue(rLabel)
          .setFontWeight("bold")
          .setBackground("#0f172a")
          .setFontColor("#ffffff");
        existingReturHeaders = sheetRetur.getRange(1, 1, 1, Math.max(11, sheetRetur.getLastColumn())).getValues()[0];
      }
    }
    sheetRetur.setFrozenRows(1);
    sheetRetur.getRange("A:B").setNumberFormat("@");
  }
}

function readDataPickupRows(ss) {
  var sheet = ss.getSheetByName(TAB_DATA_PICKUP);
  if (!sheet) return [];
  var data = sheet.getDataRange().getDisplayValues();
  var richValues = sheet.getDataRange().getRichTextValues();
  if (data.length <= 1) return [];
  var headers = data[0];
  var colOrder = findColumnIndexByHeader(headers, ["nomor order", "no order", "order"]);
  var colResi = findColumnIndexByHeader(headers, ["nomor resi", "no resi", "resi"]);
  var colJenis = findColumnIndexByHeader(headers, ["jenis pickup", "jenis"]);
  var colWaktu = findColumnIndexByHeader(headers, ["waktu pickup", "waktu"]);
  var colTanggal = findColumnIndexByHeader(headers, ["tanggal pickup", "tanggal"]);
  var colJam = findColumnIndexByHeader(headers, ["jam pickup", "jam"]);
  var colPetugas = findColumnIndexByHeader(headers, ["nama petugas", "petugas"]);
  var colPerangkat = findColumnIndexByHeader(headers, ["perangkat", "device"]);
  var colVideo = findColumnIndexByHeader(headers, ["link bukti pickup", "link video", "bukti pickup", "video"]);

  var rows = [];
  for (var i = data.length - 1; i >= 1; i--) {
    var r = data[i];
    var ordIdx = colOrder > 0 ? colOrder - 1 : 0;
    var resiIdx = colResi > 0 ? colResi - 1 : 1;
    var jenisIdx = colJenis > 0 ? colJenis - 1 : 2;
    var tglIdx = colTanggal > 0 ? colTanggal - 1 : 4;
    var jamIdx = colJam > 0 ? colJam - 1 : 5;
    var petIdx = colPetugas > 0 ? colPetugas - 1 : 6;
    var devIdx = colPerangkat > 0 ? colPerangkat - 1 : 7;
    var vidIdx = colVideo > 0 ? colVideo - 1 : 8;

    var nomorOrder = String(r[ordIdx] || "").trim();
    var nomorResi = String(r[resiIdx] || "").trim();
    if (!nomorOrder && !nomorResi) continue;
    var richCell = richValues[i] && richValues[i][vidIdx] ? richValues[i][vidIdx] : null;
    var videoUrl = (richCell && richCell.getLinkUrl()) ? richCell.getLinkUrl() : String(r[vidIdx] || "").trim();
    if (videoUrl === "Lihat video") videoUrl = "";
    var tglPickup = String(r[tglIdx] || "").trim();
    var jamPickup = String(r[jamIdx] || "").trim();
    var waktuPickup = colWaktu > 0 ? String(r[colWaktu - 1] || "").trim() : (tglPickup + " " + jamPickup).trim();
    var rawJenisSheet = String(r[jenisIdx] || "").trim().toLowerCase();
    var isInstantByResi = !nomorResi || /^(GK-?\\d|GK-|GRAB|GOSEND|GOJEK|LALA|INSTANT|SAMEDAY|SPXINST|IN-\\d+-|SD-\\d+-|BEMAWB-?|TSA-?\\d|TSA-)/i.test(nomorResi) || /^\\d+$/.test(nomorResi);
    rows.push({
      id: "gas_pkp_" + i + "_" + (nomorResi || nomorOrder),
      nomorOrder: nomorOrder,
      nomorResi: nomorResi,
      jenisPickup: (rawJenisSheet.indexOf("instant") >= 0 || rawJenisSheet.indexOf("sameday") >= 0 || isInstantByResi) ? "Instant" : "Reguler",
      waktuPickup: waktuPickup || (tglPickup + " " + jamPickup).trim(),
      tanggalPickup: tglPickup,
      jamPickup: jamPickup,
      namaPetugas: String(r[petIdx] || "").trim(),
      perangkat: String(r[devIdx] || "").trim(),
      videoUrl: videoUrl
    });
  }
  return rows;
}

function readDataReturRows(ss) {
  var sheet = ss.getSheetByName(TAB_DATA_RETUR);
  if (!sheet) return [];
  var data = sheet.getDataRange().getDisplayValues();
  var richValues = sheet.getDataRange().getRichTextValues();
  if (data.length <= 1) return [];
  var headers = data[0];
  var colOrder = findColumnIndexByHeader(headers, ["nomor order", "no order", "order"]);
  var colResi = findColumnIndexByHeader(headers, ["nomor resi", "no resi", "resi"]);
  var colKondisi = findColumnIndexByHeader(headers, ["kondisi"]);
  var colCatatan = findColumnIndexByHeader(headers, ["catatan"]);
  var colLinks = findColumnIndexByHeader(headers, ["link foto", "foto"]);
  var colVideo = findColumnIndexByHeader(headers, ["link video", "video"]);
  var colPetugas = findColumnIndexByHeader(headers, ["nama petugas", "petugas"]);
  var colTanggal = findColumnIndexByHeader(headers, ["tanggal retur", "tanggal"]);
  var colJam = findColumnIndexByHeader(headers, ["jam retur", "jam"]);
  var colPerangkat = findColumnIndexByHeader(headers, ["perangkat", "device"]);

  var rows = [];
  for (var i = data.length - 1; i >= 1; i--) {
    var r = data[i];
    var ordIdx = colOrder > 0 ? colOrder - 1 : 0;
    var resiIdx = colResi > 0 ? colResi - 1 : 1;
    var nomorOrder = String(r[ordIdx] || "").trim();
    var nomorResi = String(r[resiIdx] || "").trim();
    if (!nomorOrder && !nomorResi) continue;

    var linksIdx = (colLinks > 0 ? colLinks : 6) - 1;
    var extractedPhotoUrls = [];
    var richPhotosCell = richValues[i] && richValues[i][linksIdx] ? richValues[i][linksIdx] : null;
    if (richPhotosCell && typeof richPhotosCell.getRuns === "function") {
      var photoRuns = richPhotosCell.getRuns();
      for (var rIdx = 0; rIdx < photoRuns.length; rIdx++) {
        var runUrl = photoRuns[rIdx].getLinkUrl();
        if (runUrl && extractedPhotoUrls.indexOf(runUrl) === -1) {
          extractedPhotoUrls.push(String(runUrl).trim());
        }
      }
    }
    var rawPhotoLinks = String(r[linksIdx] || "").trim();
    var photoParts = rawPhotoLinks ? rawPhotoLinks.split(/\\n|,/) : [];
    for (var pp = 0; pp < photoParts.length; pp++) {
      var uRaw = String(photoParts[pp] || "").trim();
      if (uRaw && uRaw.indexOf("http") === 0 && extractedPhotoUrls.indexOf(uRaw) === -1) {
        extractedPhotoUrls.push(uRaw);
      }
    }
    var photos = [];
    var tglRetur = String(r[(colTanggal > 0 ? colTanggal : 9) - 1] || "").trim();
    var jamRetur = String(r[(colJam > 0 ? colJam : 10) - 1] || "").trim();
    for (var pIdx = 0; pIdx < extractedPhotoUrls.length; pIdx++) {
      var u = String(extractedPhotoUrls[pIdx] || "").trim();
      if (!u) continue;
      photos.push({
        id: "gas_ret_ph_" + i + "_" + (pIdx + 1),
        fileName: "Retur_Foto_" + (pIdx + 1) + ".jpg",
        url: u,
        capturedAt: (tglRetur + " " + jamRetur).trim()
      });
    }

    var vidIdx = (colVideo > 0 ? colVideo : 7) - 1;
    var richVid = richValues[i] && richValues[i][vidIdx] ? richValues[i][vidIdx] : null;
    var videoUrl = (richVid && richVid.getLinkUrl()) ? richVid.getLinkUrl() : String(r[vidIdx] || "").trim();
    if (videoUrl === "Lihat video retur") videoUrl = "";

    rows.push({
      id: "gas_ret_" + i + "_" + (nomorOrder || nomorResi).replace(/[^a-zA-Z0-9]/g, "").slice(0, 16),
      nomorOrder: nomorOrder,
      nomorResi: nomorResi,
      scannedCode: nomorOrder || nomorResi,
      kondisi: String(r[(colKondisi > 0 ? colKondisi : 3) - 1] || "").trim(),
      catatan: String(r[(colCatatan > 0 ? colCatatan : 4) - 1] || "").trim(),
      photos: photos,
      videoUrl: videoUrl,
      videoFileName: videoUrl ? ("Retur_Video_" + sanitizeOrderCodeForFileInGas(nomorOrder || nomorResi, "RETUR") + ".mp4") : "",
      videoDurationSeconds: 0,
      namaPetugas: String(r[(colPetugas > 0 ? colPetugas : 8) - 1] || "").trim(),
      tanggalRetur: tglRetur,
      jamRetur: jamRetur,
      perangkat: String(r[(colPerangkat > 0 ? colPerangkat : 11) - 1] || "").trim(),
      timestampMs: Date.now() - i * 1000,
      uploadStatus: "synced"
    });
  }
  return rows;
}

function recordPickupToSheetAndDrive(ss, pData) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheetPickup = ss.getSheetByName(TAB_DATA_PICKUP);
    if (!sheetPickup) {
      ensureSheetsExist(ss);
      sheetPickup = ss.getSheetByName(TAB_DATA_PICKUP);
    }
    var nomorOrder = String(pData.nomorOrder || "").trim();
    var nomorResi = String(pData.nomorResi || "").trim();
    if (nomorOrder === "-") nomorOrder = "";
    if (nomorResi === "-") nomorResi = "";
    if (!nomorOrder && !nomorResi) {
      return jsonResponse({ status: "error", message: "Nomor Order atau Resi pickup kosong." });
    }

    var rawJenis = String(pData.jenisPickup || "").trim();
    var rawJenisDetail = String(pData.jenisDetail || "").trim();
    var resiTokensForJenis = nomorResi
      ? nomorResi.split(",").map(function(t) { return t.trim(); }).filter(function(t) { return Boolean(t) && t !== "-"; })
      : [];
    var isNumericOnlyResi = resiTokensForJenis.length > 0 && resiTokensForJenis.every(function(t) { return /^\\d+$/.test(t); });
    var detectedDetailFromResi = "";
    for (var rtIdx = 0; rtIdx < resiTokensForJenis.length; rtIdx++) {
      var rt = resiTokensForJenis[rtIdx];
      if (/^IN-\\d+-[A-Za-z0-9-]+$/i.test(rt)) { detectedDetailFromResi = "Instant (Grab Shopee)"; break; }
      if (/^SD-\\d+-[A-Za-z0-9-]+$/i.test(rt)) { detectedDetailFromResi = "Instant (Grab TikTok)"; break; }
      if (/^BEMAWB-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$/i.test(rt)) { detectedDetailFromResi = "Sameday (Blitz-ID)"; break; }
      if (/^TSA-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$/i.test(rt)) { detectedDetailFromResi = "Sameday (Anteraja Sameday)"; break; }
      if (/^34\\d{11,20}$/.test(rt) || /^SPXINST[A-Za-z0-9-]*$/i.test(rt)) { detectedDetailFromResi = "Instant (Shopee)"; break; }
      if (/^GK-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$/i.test(rt)) { detectedDetailFromResi = "Instant (Gojek)"; break; }
      if (/^(GRAB|GOSEND|GOJEK|LALA|INSTANT|SAMEDAY)/i.test(rt)) { detectedDetailFromResi = "Instant"; break; }
    }
    var rawJenisLower = rawJenis.toLowerCase();
    var isInstantOrSameday =
      rawJenisLower.indexOf("instant") >= 0 ||
      rawJenisLower.indexOf("sameday") >= 0 ||
      !nomorResi ||
      isNumericOnlyResi ||
      Boolean(detectedDetailFromResi);
    var detectedRegulerLabel = "Reguler";
    if (!isInstantOrSameday) {
      var ordTok = String(nomorOrder || "").split(",")[0].trim();
      var resTok = resiTokensForJenis[0] || "";
      if (/^(?=.*[A-Za-z])(?=.*\\d)[A-Za-z0-9]{14}$/.test(ordTok)) {
        detectedRegulerLabel = "Reguler Shopee";
      } else if (/^\\d{17,19}$/.test(ordTok) && !/^34\\d{11,20}$/.test(ordTok)) {
        detectedRegulerLabel = "Reguler TikTok";
      } else if (/^SPX/i.test(resTok)) {
        detectedRegulerLabel = "Reguler Shopee";
      } else if (/^(JX\\d|JT\\d|LXAD[-A-Z0-9]*\\d|TTS[-A-Z0-9]*\\d|TT\\d)/i.test(resTok)) {
        detectedRegulerLabel = "Reguler TikTok";
      }
    }
    var jenisPickup = isInstantOrSameday
      ? (rawJenisDetail || detectedDetailFromResi || "Instant")
      : (rawJenisDetail || detectedRegulerLabel);
    var namaPetugas = String(pData.namaPetugas || "Petugas").trim();
    var now = new Date();
    var tanggalPickup = String(pData.tanggalPickup || Utilities.formatDate(now, "Asia/Jakarta", "dd/MM/yyyy")).trim();
    var jamPickup = String(pData.jamPickup || Utilities.formatDate(now, "Asia/Jakarta", "HH:mm")).trim();
    var waktuPickup = String(pData.waktuPickup || (tanggalPickup + " " + jamPickup).trim()).trim();
    var perangkat = String(pData.perangkat || "").trim();
    var fileUrl = String(pData.linkVideo || "").trim();
    var fileId = String(pData.videoFileId || "").trim();

    // Lengkapi Nomor Order & tanggal packing asal dari tab Data Packing bila pickup discan via Resi
    var pickupLookup = lookupOrderAndPackingDateInGas(ss, nomorOrder, nomorResi);
    if (!nomorOrder && pickupLookup.nomorOrder) {
      nomorOrder = pickupLookup.nomorOrder;
    }

    if (fileId) {
      ensureDriveFileAccessibleInGas(fileId, ss);
      try {
        var prePickupRoot = getOrCreateRootFolder(
          pData.driveRootFolderName || "",
          pData.driveRootFolderId || ""
        );
        var prePickupResolved = resolveUnifiedOrderFolderInGas(
          prePickupRoot,
          pickupLookup.tanggalPacking || pData.dateFolder || "",
          nomorOrder,
          nomorResi,
          pData.orderFolderName || "",
          "Proses Kirim"
        );
        var prePickupFile = DriveApp.getFileById(fileId);
        if (prePickupFile && typeof prePickupFile.moveTo === "function") {
          var alreadyInPickupFolder = false;
          var pkParents = prePickupFile.getParents();
          while (pkParents.hasNext()) {
            if (pkParents.next().getId() === prePickupResolved.orderFolder.getId()) {
              alreadyInPickupFolder = true;
              break;
            }
          }
          if (!alreadyInPickupFolder) {
            prePickupFile.moveTo(prePickupResolved.orderFolder);
          }
        }
        if (!fileUrl && prePickupFile) {
          fileUrl = prePickupFile.getUrl();
        }
      } catch (pickupMoveErr) {}
      if (!fileUrl) {
        fileUrl = "https://drive.google.com/file/d/" + fileId + "/view?usp=drivesdk";
      }
    }

    if (!fileUrl && pData.videoBase64 && String(pData.videoBase64).length > 0) {
      var rootFolder = getOrCreateRootFolder(
        pData.driveRootFolderName || "",
        pData.driveRootFolderId || ""
      );
      var resolvedPickupFolder = resolveUnifiedOrderFolderInGas(
        rootFolder,
        pickupLookup.tanggalPacking || pData.dateFolder || "",
        nomorOrder,
        nomorResi,
        pData.orderFolderName || "",
        "Proses Kirim"
      );
      var orderFolder = resolvedPickupFolder.orderFolder;
      var decodedBytes = safeBase64DecodeInGas(String(pData.videoBase64));
      var mimeType = String(pData.mimeType || "video/mp4").split(";")[0].trim() || "video/mp4";
      var defaultPickupFileName = sanitizeOrderCodeForFileInGas(nomorOrder || nomorResi, "INSTANT") + "_PICKUP_" + sanitizePicForFileInGas(namaPetugas, "Petugas") + (mimeType.toLowerCase().indexOf("mp4") !== -1 ? ".mp4" : ".webm");
      var fileName = String(pData.fileName || defaultPickupFileName);
      if (decodedBytes && decodedBytes.length > 0) {
        var blob = Utilities.newBlob(decodedBytes, mimeType, fileName);
        var driveFile = orderFolder.createFile(blob);
        ensureDriveFileAccessibleInGas(driveFile, ss);
        fileId = driveFile.getId();
        fileUrl = driveFile.getUrl();
      }
    }

    var headers = sheetPickup.getRange(1, 1, 1, Math.max(8, sheetPickup.getLastColumn())).getDisplayValues()[0];
    var colOrder = findColumnIndexByHeader(headers, ["nomor order", "no order", "order"]) || 1;
    var colResi = findColumnIndexByHeader(headers, ["nomor resi", "no resi", "resi"]) || 2;
    var colJenis = findColumnIndexByHeader(headers, ["jenis pickup", "jenis"]) || 3;
    var colWaktu = findColumnIndexByHeader(headers, ["waktu pickup", "waktu"]);
    var colTanggal = findColumnIndexByHeader(headers, ["tanggal pickup", "tanggal"]);
    var colJam = findColumnIndexByHeader(headers, ["jam pickup", "jam"]);
    var colPetugas = findColumnIndexByHeader(headers, ["nama petugas", "petugas"]);
    var colPerangkat = findColumnIndexByHeader(headers, ["perangkat", "device"]);
    var colVideo = findColumnIndexByHeader(headers, ["link bukti pickup", "link video", "bukti pickup", "video"]);

    var newRowNum = sheetPickup.getLastRow() + 1;
    if (colOrder > 0) sheetPickup.getRange(newRowNum, colOrder).setNumberFormat("@").setValue(nomorOrder);
    if (colResi > 0) sheetPickup.getRange(newRowNum, colResi).setNumberFormat("@").setValue(nomorResi);
    if (colJenis > 0) sheetPickup.getRange(newRowNum, colJenis).setValue(jenisPickup);
    if (colWaktu > 0) sheetPickup.getRange(newRowNum, colWaktu).setValue(waktuPickup);
    if (colTanggal > 0) sheetPickup.getRange(newRowNum, colTanggal).setValue(parseToSheetDateObject(tanggalPickup)).setNumberFormat("dd/mm/yyyy");
    if (colJam > 0) sheetPickup.getRange(newRowNum, colJam).setValue(jamPickup).setNumberFormat("HH:mm");
    if (colPetugas > 0) sheetPickup.getRange(newRowNum, colPetugas).setValue(namaPetugas);
    if (colPerangkat > 0) sheetPickup.getRange(newRowNum, colPerangkat).setNumberFormat("@").setValue(perangkat);
    if (colVideo > 0) {
      if (fileUrl) {
        var richLink = SpreadsheetApp.newRichTextValue().setText("Lihat video").setLinkUrl(fileUrl).build();
        sheetPickup.getRange(newRowNum, colVideo).setRichTextValue(richLink);
      } else {
        sheetPickup.getRange(newRowNum, colVideo).setValue("");
      }
    }
    SpreadsheetApp.flush();

    return jsonResponse({
      status: "ok",
      schemaVersion: GAS_SCHEMA_VERSION,
      fileId: fileId,
      fileUrl: fileUrl,
      message: "Data pickup tersimpan di Spreadsheet & Drive."
    });
  } finally {
    lock.releaseLock();
  }
}

function recordReturToSheetAndDrive(ss, rData) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheetRetur = ss.getSheetByName(TAB_DATA_RETUR);
    if (!sheetRetur) {
      ensureSheetsExist(ss);
      sheetRetur = ss.getSheetByName(TAB_DATA_RETUR);
    }
    var nomorOrder = String(rData.nomorOrder || "").trim();
    var nomorResi = String(rData.nomorResi || "").trim();
    if (nomorOrder === "-") nomorOrder = "";
    if (nomorResi === "-") nomorResi = "";
    if (!nomorOrder && !nomorResi) {
      return jsonResponse({ status: "error", message: "Nomor Order atau Resi retur kosong." });
    }

    var kondisi = String(rData.kondisi || "").trim();
    var catatan = String(rData.catatan || "").trim();
    var namaPetugas = String(rData.namaPetugas || "Petugas").trim();
    var now = new Date();
    var tanggalRetur = String(rData.tanggalRetur || Utilities.formatDate(now, "Asia/Jakarta", "dd/MM/yyyy")).trim();
    var jamRetur = String(rData.jamRetur || Utilities.formatDate(now, "Asia/Jakarta", "HH:mm")).trim();
    var perangkat = String(rData.perangkat || "").trim();

    // Cari Nomor Order & tanggal packing asal di Data Packing / Data Pickup agar file Retur
    // langsung masuk ke folder #<NomorOrder> yang sudah ada (tanpa membuat folder Retur terpisah)
    var returLookup = lookupOrderAndPackingDateInGas(ss, nomorOrder, nomorResi);
    if (!nomorOrder && returLookup.nomorOrder) {
      nomorOrder = returLookup.nomorOrder;
    }
    if (!nomorResi && returLookup.nomorResi) {
      nomorResi = returLookup.nomorResi;
    }

    var rootFolder = getOrCreateRootFolder(
      rData.driveRootFolderName || "",
      rData.driveRootFolderId || ""
    );
    var resolvedReturFolder = resolveUnifiedOrderFolderInGas(
      rootFolder,
      rData.dateFolder || tanggalRetur || returLookup.tanggalPacking || "",
      nomorOrder,
      nomorResi,
      rData.orderFolderName || "",
      "Retur"
    );
    var itemFolder = resolvedReturFolder.orderFolder;

    var uploadedPhotoUrls = [];
    var incomingPhotos = Array.isArray(rData.photos) ? rData.photos : [];
    for (var pi = 0; pi < incomingPhotos.length; pi++) {
      var ph = incomingPhotos[pi] || {};
      if (ph.base64 && String(ph.base64).length > 0) {
        var phBytes = safeBase64DecodeInGas(String(ph.base64));
        if (phBytes && phBytes.length > 0) {
          var phMime = String(ph.mimeType || "image/jpeg").split(";")[0].trim() || "image/jpeg";
          var phName = String(ph.fileName || ("Retur_Foto_" + (pi + 1) + ".jpg"));
          var phBlob = Utilities.newBlob(phBytes, phMime, phName);
          var phFile = itemFolder.createFile(phBlob);
          ensureDriveFileAccessibleInGas(phFile, ss);
          uploadedPhotoUrls.push(phFile.getUrl());
        }
      } else if (ph.url && String(ph.url).indexOf("http") === 0) {
        uploadedPhotoUrls.push(String(ph.url));
      }
    }

    var videoUrl = String(rData.videoUrl || "").trim();
    var preUploadedVideoFileId = String(rData.videoFileId || "").trim();
    if (preUploadedVideoFileId) {
      ensureDriveFileAccessibleInGas(preUploadedVideoFileId, ss);
      try {
        var preReturVidFile = DriveApp.getFileById(preUploadedVideoFileId);
        if (preReturVidFile && typeof preReturVidFile.moveTo === "function") {
          var alreadyInReturFolder = false;
          var rvParents = preReturVidFile.getParents();
          while (rvParents.hasNext()) {
            if (rvParents.next().getId() === itemFolder.getId()) {
              alreadyInReturFolder = true;
              break;
            }
          }
          if (!alreadyInReturFolder) {
            preReturVidFile.moveTo(itemFolder);
          }
        }
        if (!videoUrl && preReturVidFile) {
          videoUrl = preReturVidFile.getUrl();
        }
      } catch (returMoveErr) {}
      if (!videoUrl) {
        videoUrl = "https://drive.google.com/file/d/" + preUploadedVideoFileId + "/view?usp=drivesdk";
      }
    }
    if (!videoUrl && rData.videoBase64 && String(rData.videoBase64).length > 0) {
      var vidBytes = safeBase64DecodeInGas(String(rData.videoBase64));
      if (vidBytes && vidBytes.length > 0) {
        var vidMime = String(rData.mimeType || "video/mp4").split(";")[0].trim() || "video/mp4";
        var vidName = String(rData.videoFileName || ("Retur_Video_" + sanitizeOrderCodeForFileInGas(nomorOrder || nomorResi, "RETUR") + ".mp4"));
        var vidBlob = Utilities.newBlob(vidBytes, vidMime, vidName);
        var vidFile = itemFolder.createFile(vidBlob);
        ensureDriveFileAccessibleInGas(vidFile, ss);
        videoUrl = vidFile.getUrl();
      }
    }

    // Cari apakah Nomor Order / Resi sudah ada di tab Data Retur agar 1 order/resi = 1 baris gabungan
    var existingData = sheetRetur.getDataRange().getDisplayValues();
    var targetRow = -1;
    var orderLower = nomorOrder.toLowerCase();
    var resiLower = nomorResi.toLowerCase();
    for (var i = 1; i < existingData.length; i++) {
      var rowO = String(existingData[i][0] || "").trim().toLowerCase();
      var rowR = String(existingData[i][1] || "").trim().toLowerCase();
      if ((orderLower && rowO === orderLower) || (resiLower && rowR === resiLower)) {
        targetRow = i + 1;
        break;
      }
    }

    if (targetRow === -1) {
      targetRow = sheetRetur.getLastRow() + 1;
    } else {
      var prevPhotoUrls = [];
      var prevLinksRich = sheetRetur.getRange(targetRow, 6).getRichTextValue();
      if (prevLinksRich && typeof prevLinksRich.getRuns === "function") {
        var prevRuns = prevLinksRich.getRuns();
        for (var pr = 0; pr < prevRuns.length; pr++) {
          var prevRunUrl = prevRuns[pr].getLinkUrl();
          if (prevRunUrl && prevPhotoUrls.indexOf(prevRunUrl) === -1) {
            prevPhotoUrls.push(String(prevRunUrl).trim());
          }
        }
      }
      var prevLinksRaw = String(sheetRetur.getRange(targetRow, 6).getDisplayValue() || "").trim();
      if (prevLinksRaw) {
        var prevParts = prevLinksRaw.split(/\\n/);
        for (var k = 0; k < prevParts.length; k++) {
          var prevU = String(prevParts[k] || "").trim();
          if (prevU && prevU.indexOf("http") === 0 && prevPhotoUrls.indexOf(prevU) === -1) {
            prevPhotoUrls.push(prevU);
          }
        }
      }
      for (var pv = prevPhotoUrls.length - 1; pv >= 0; pv--) {
        if (uploadedPhotoUrls.indexOf(prevPhotoUrls[pv]) === -1) {
          uploadedPhotoUrls.unshift(prevPhotoUrls[pv]);
        }
      }
      if (!videoUrl) {
        var prevVidVal = sheetRetur.getRange(targetRow, 7).getRichTextValue();
        videoUrl = (prevVidVal && prevVidVal.getLinkUrl()) ? prevVidVal.getLinkUrl() : String(sheetRetur.getRange(targetRow, 7).getDisplayValue() || "").trim();
      }
    }

    sheetRetur.getRange(targetRow, 1).setNumberFormat("@").setValue(nomorOrder);
    sheetRetur.getRange(targetRow, 2).setNumberFormat("@").setValue(nomorResi);
    sheetRetur.getRange(targetRow, 3).setValue(kondisi);
    sheetRetur.getRange(targetRow, 4).setValue(catatan);
    sheetRetur.getRange(targetRow, 5).setValue(uploadedPhotoUrls.length);
    if (uploadedPhotoUrls.length > 0) {
      var joinedPhotoText = uploadedPhotoUrls.join("\\n");
      var photoRichBuilder = SpreadsheetApp.newRichTextValue().setText(joinedPhotoText);
      var photoOffset = 0;
      for (var lu = 0; lu < uploadedPhotoUrls.length; lu++) {
        var linkStr = String(uploadedPhotoUrls[lu] || "");
        var linkEnd = photoOffset + linkStr.length;
        if (linkStr.indexOf("http") === 0) {
          photoRichBuilder.setLinkUrl(photoOffset, linkEnd, linkStr);
        }
        photoOffset = linkEnd + 1;
      }
      sheetRetur.getRange(targetRow, 6).setRichTextValue(photoRichBuilder.build());
    } else {
      sheetRetur.getRange(targetRow, 6).setValue("");
    }
    if (videoUrl && videoUrl.indexOf("http") === 0) {
      var vidRich = SpreadsheetApp.newRichTextValue().setText("Lihat video retur").setLinkUrl(videoUrl).build();
      sheetRetur.getRange(targetRow, 7).setRichTextValue(vidRich);
    } else {
      sheetRetur.getRange(targetRow, 7).setValue(videoUrl);
    }
    sheetRetur.getRange(targetRow, 8).setValue(namaPetugas);
    sheetRetur.getRange(targetRow, 9).setValue(parseToSheetDateObject(tanggalRetur)).setNumberFormat("dd/mm/yyyy");
    sheetRetur.getRange(targetRow, 10).setValue(jamRetur).setNumberFormat("HH:mm");
    sheetRetur.getRange(targetRow, 11).setNumberFormat("@").setValue(perangkat);
    SpreadsheetApp.flush();

    return jsonResponse({
      status: "ok",
      schemaVersion: GAS_SCHEMA_VERSION,
      photoUrls: uploadedPhotoUrls,
      videoUrl: videoUrl,
      folderUrl: itemFolder.getUrl(),
      message: "Bukti foto & video retur tersimpan di Spreadsheet & Drive."
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Membaca daftar perangkat dari tab "Daftar Perangkat" (3 Kolom)
 */
function readDaftarPerangkatRows(ss) {
  var sheet = ss.getSheetByName(TAB_DAFTAR_PERANGKAT);
  if (!sheet) return [];

  var data = sheet.getDataRange().getDisplayValues();
  if (data.length <= 1) return [];

  var headers = data[0];
  var colNama = findColumnIndexByHeader(headers, ["nama perangkat", "perangkat", "nama"]);
  var colAktif = findColumnIndexByHeader(headers, ["aktif", "status"]);
  var colTanggal = findColumnIndexByHeader(headers, ["tanggal ditambahkan", "tanggal"]);

  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var r = data[i];
    var nama = String(r[(colNama > 0 ? colNama : 1) - 1] || "").trim();
    if (!nama) continue;

    var rawAktif = String(r[(colAktif > 0 ? colAktif : 2) - 1] || "Ya").trim().toLowerCase();
    var aktif = (rawAktif === "tidak" || rawAktif === "no" || rawAktif === "false") ? "Tidak" : "Ya";
    var tgl = String(r[(colTanggal > 0 ? colTanggal : 3) - 1] || "").trim();

    rows.push({
      namaPerangkat: nama,
      aktif: aktif,
      tanggalDitambahkan: tgl
    });
  }
  return rows;
}

/**
 * Menambahkan perangkat baru oleh Admin (validasi 2-30 karakter, tidak boleh nama ganda case-insensitive,
 * dan dicatat di "Log Kejadian" dengan Jenis: "Tambah perangkat")
 */
function addDeviceByAdmin(ss, actorAdminName, rawDeviceName) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var cleanName = String(rawDeviceName || "").trim();
    if (cleanName.length < 2 || cleanName.length > 30) {
      return jsonResponse({ status: "error", message: "Nama perangkat harus 2 sampai 30 karakter." });
    }

    var sheet = ss.getSheetByName(TAB_DAFTAR_PERANGKAT);
    var existing = readDaftarPerangkatRows(ss);
    var lower = cleanName.toLowerCase();
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].namaPerangkat.toLowerCase() === lower) {
        return jsonResponse({ status: "error", message: 'Nama perangkat "' + cleanName + '" sudah ada. Gunakan nama lain.' });
      }
    }

    var tglStr = Utilities.formatDate(new Date(), "Asia/Jakarta", "dd/MM/yyyy");
    var nextRow = sheet.getLastRow() + 1;
    sheet.getRange(nextRow, 1).setNumberFormat("@").setValue(cleanName);
    sheet.getRange(nextRow, 2).setValue("Ya");
    sheet.getRange(nextRow, 3).setNumberFormat("@").setValue(tglStr);

    writeLogKejadian(ss, actorAdminName, "Tambah perangkat", "-", "-", "Perangkat baru ditambahkan: " + cleanName);
    SpreadsheetApp.flush();

    var updated = readDaftarPerangkatRows(ss);
    return jsonResponse({
      status: "ok",
      message: "Perangkat " + cleanName + " berhasil ditambahkan.",
      devices: updated,
      activeDevices: updated.filter(function(d) { return d.aktif === "Ya"; })
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Menonaktifkan perangkat oleh Admin (mengubah kolom Aktif menjadi "Tidak",
 * dan dicatat di "Log Kejadian" dengan Jenis: "Nonaktifkan perangkat")
 */
function deactivateDeviceByAdmin(ss, actorAdminName, rawDeviceName) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var cleanName = String(rawDeviceName || "").trim();
    var lower = cleanName.toLowerCase();
    var sheet = ss.getSheetByName(TAB_DAFTAR_PERANGKAT);
    var data = sheet.getDataRange().getDisplayValues();
    if (data.length <= 1) {
      return jsonResponse({ status: "error", message: "Daftar perangkat kosong." });
    }

    var headers = data[0];
    var colNama = findColumnIndexByHeader(headers, ["nama perangkat", "perangkat", "nama"]);
    var colAktif = findColumnIndexByHeader(headers, ["aktif", "status"]);
    var namaIdx = colNama > 0 ? colNama : 1;
    var aktifIdx = colAktif > 0 ? colAktif : 2;

    var foundCanonical = "";
    for (var i = 1; i < data.length; i++) {
      var rNama = String(data[i][namaIdx - 1] || "").trim();
      if (rNama.toLowerCase() === lower) {
        sheet.getRange(i + 1, aktifIdx).setValue("Tidak");
        foundCanonical = rNama;
        break;
      }
    }

    if (!foundCanonical) {
      return jsonResponse({ status: "error", message: "Perangkat tidak ditemukan." });
    }

    writeLogKejadian(ss, actorAdminName, "Nonaktifkan perangkat", "-", "-", "Perangkat dinonaktifkan: " + foundCanonical);
    SpreadsheetApp.flush();

    var updated = readDaftarPerangkatRows(ss);
    return jsonResponse({
      status: "ok",
      message: "Perangkat " + foundCanonical + " berhasil dinonaktifkan.",
      devices: updated,
      activeDevices: updated.filter(function(d) { return d.aktif === "Ya"; })
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Membaca daftar pola dari tab "Pola Nomor" (6 Kolom) berdasarkan NAMA HEADER
 */
function readPolaNomorRows(ss) {
  var sheet = ss.getSheetByName(TAB_POLA_NOMOR);
  if (!sheet) return [];

  var data = sheet.getDataRange().getDisplayValues();
  if (data.length <= 1) return [];

  var headers = data[0];
  var colJenis = findColumnIndexByHeader(headers, ["jenis"]);
  var colNama = findColumnIndexByHeader(headers, ["nama pola", "nama"]);
  var colAwalan = findColumnIndexByHeader(headers, ["awalan", "prefix"]);
  var colPanjang = findColumnIndexByHeader(headers, ["panjang", "length"]);
  var colFormat = findColumnIndexByHeader(headers, ["format", "regex"]);
  var colAktif = findColumnIndexByHeader(headers, ["aktif", "status"]);

  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var r = data[i];
    var rawJenis = String(r[(colJenis > 0 ? colJenis : 1) - 1] || "").trim();
    if (!rawJenis) continue;

    var jenis = (rawJenis.toLowerCase() === "order" || rawJenis.toLowerCase() === "nomor order") ? "Order" : "Resi";
    var rawAktif = String(r[(colAktif > 0 ? colAktif : 6) - 1] || "Ya").trim().toLowerCase();
    var aktif = (rawAktif === "tidak" || rawAktif === "no" || rawAktif === "false") ? "Tidak" : "Ya";

    rows.push({
      jenis: jenis,
      namaPola: String(r[(colNama > 0 ? colNama : 2) - 1] || "").trim(),
      awalan: String(r[(colAwalan > 0 ? colAwalan : 3) - 1] || "").trim(),
      panjang: String(r[(colPanjang > 0 ? colPanjang : 4) - 1] || "").trim(),
      format: String(r[(colFormat > 0 ? colFormat : 5) - 1] || "").trim(),
      aktif: aktif
    });
  }
  return rows;
}

// [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Format Kolom Tanggal (dd/mm/yyyy) & Jam Packing (HH:mm) Berdasarkan Nama Header]
/**
 * Atur format teks biasa (@) pada Kolom A & B, format tanggal (dd/mm/yyyy), format jam (HH:mm),
 * serta aturan warna otomatis (Conditional Formatting) pada tab "Data Packing"
 */
function setupDataPackingFormatting(optSheet) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetPacking = optSheet || ss.getSheetByName(TAB_DATA_PACKING);
  if (!sheetPacking) return;

  sheetPacking.getRange("A:B").setNumberFormat("@");

  var headers = sheetPacking.getRange(1, 1, 1, Math.max(9, sheetPacking.getLastColumn())).getValues()[0];
  var colTanggal = findColumnIndexByHeader(headers, ["tanggal packing", "tgl packing", "tanggal"]);
  var colJam = findColumnIndexByHeader(headers, ["jam packing", "waktu packing", "jam"]);
  var colProductFmt = findColumnIndexByHeader(headers, ["product", "produk", "nama produk"]);
  var colCeklisFmtHeader = findColumnIndexByHeader(headers, ["ceklis produk", "ceklis", "checklist"]);
  var maxRows = Math.max(2, sheetPacking.getMaxRows());

  if (colTanggal > 0) {
    sheetPacking.getRange(2, colTanggal, maxRows - 1, 1).setNumberFormat("dd/mm/yyyy");
  }
  if (colJam > 0) {
    sheetPacking.getRange(2, colJam, maxRows - 1, 1).setNumberFormat("HH:mm");
  }
  if (colProductFmt > 0) {
    sheetPacking.getRange(2, colProductFmt, maxRows - 1, 1).setNumberFormat("@").setWrap(true);
  }
  if (colCeklisFmtHeader > 0) {
    sheetPacking.getRange(2, colCeklisFmtHeader, maxRows - 1, 1).setNumberFormat("@").setWrap(true);
  }
// [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Format Kolom Tanggal & Jam Packing]

  try {
    var rangeColA = sheetPacking.getRange("A2:A5000");
    var rangeColB = sheetPacking.getRange("B2:B5000");

    var ruleDuplicateOrderRed = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=AND(A2<>""; COUNTIF($A$2:$A$5000; A2)>1)')
      .setBackground("#fecaca")
      .setFontColor("#991b1b")
      .setBold(true)
      .setRanges([rangeColA])
      .build();

    var ruleDuplicateResiYellow = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=AND(B2<>""; COUNTIF($B$2:$B$5000; B2)>1)')
      .setBackground("#fef08a")
      .setFontColor("#854d0e")
      .setBold(true)
      .setRanges([rangeColB])
      .build();

    var rulesList = [ruleDuplicateOrderRed, ruleDuplicateResiYellow];
    var colCeklisFmt = findColumnIndexByHeader(headers, ["ceklis produk", "ceklis", "checklist"]);
    if (colCeklisFmt > 0) {
      var rangeCeklis = sheetPacking.getRange(2, colCeklisFmt, 4999, 1);
      rulesList.push(
        SpreadsheetApp.newConditionalFormatRule()
          .whenTextContains("Sesuai")
          .setBackground("#dcfce7")
          .setFontColor("#166534")
          .setBold(true)
          .setRanges([rangeCeklis])
          .build(),
        SpreadsheetApp.newConditionalFormatRule()
          .whenTextContains("Tidak Sesuai")
          .setBackground("#fee2e2")
          .setFontColor("#991b1b")
          .setBold(true)
          .setRanges([rangeCeklis])
          .build()
      );
    }

    sheetPacking.setConditionalFormatRules(rulesList);
  } catch (e) {}
}

/**
 * Cari nomor kolom (1-indexed) berdasarkan NAMA HEADER (bukan posisi kolom tetap)
 */
function findColumnIndexByHeader(headers, keywords) {
  for (var j = 0; j < keywords.length; j++) {
    for (var i = 0; i < headers.length; i++) {
      var hExact = String(headers[i] || "").toLowerCase().trim();
      if (hExact === keywords[j]) {
        return i + 1;
      }
    }
  }
  for (var j2 = 0; j2 < keywords.length; j2++) {
    for (var i2 = 0; i2 < headers.length; i2++) {
      var hSub = String(headers[i2] || "").toLowerCase().trim();
      if (hSub.indexOf(keywords[j2]) !== -1) {
        return i2 + 1;
      }
    }
  }
  return -1;
}

// [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Peta Kolom "Daftar Packer" 8 Kolom]
/**
 * Peta kolom "Daftar Packer" (8 Kolom) berdasarkan NAMA HEADER
 */
function resolveDaftarPackerColumns(headers) {
  var colNama = findColumnIndexByHeader(headers, ["nama packer", "nama"]);
  var colPin = findColumnIndexByHeader(headers, ["pin"]);
  var colPeran = findColumnIndexByHeader(headers, ["peran", "role"]);
  var colStatus = findColumnIndexByHeader(headers, ["status"]);
  var colTanggal = findColumnIndexByHeader(headers, ["tanggal ditambahkan", "tgl ditambahkan", "tanggal"]);
  var colGagal = findColumnIndexByHeader(headers, ["gagal berturut", "gagal"]);
  var colTerkunci = findColumnIndexByHeader(headers, ["terkunci sampai", "terkunci"]);
  var colFotoProfil = findColumnIndexByHeader(headers, ["foto profil", "foto", "avatar"]);

  return {
    nama: colNama > 0 ? colNama : 1,
    pin: colPin > 0 ? colPin : 2,
    peran: colPeran > 0 ? colPeran : 3,
    status: colStatus > 0 ? colStatus : 4,
    tanggal: colTanggal > 0 ? colTanggal : 5,
    gagal: colGagal > 0 ? colGagal : 6,
    terkunci: colTerkunci > 0 ? colTerkunci : 7,
    fotoProfil: colFotoProfil > 0 ? colFotoProfil : 8
  };
}
// [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Peta Kolom "Daftar Packer" 8 Kolom]

/**
 * BUKTI PIN TIDAK PERNAH DIKIRIM KE BROWSER:
 * Fungsi getActivePackerNamesOnly hanya mengambil kolom "Nama Packer" dari baris berstatus "Aktif".
 */
function getActivePackerNamesOnly(ss) {
  const sheet = ss.getSheetByName(TAB_DAFTAR_PACKER);
  if (!sheet) return [];

  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];

  const cols = resolveDaftarPackerColumns(data[0]);
  const names = [];

  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    const nama = String(row[cols.nama - 1] || "").trim();
    const status = String(row[cols.status - 1] || "Aktif").trim();
    if (nama && status.toLowerCase() === "aktif") {
      names.push(nama);
    }
  }

  return Array.from(new Set(names)).sort(function(a, b) {
    return a.localeCompare(b, "id");
  });
}

/**
 * Verifikasi PIN 6 digit dengan penguncian 15 menit setelah 5x salah berturut-turut.
 */
function normalizePin6DigitsInGas(rawVal) {
  if (rawVal === null || rawVal === undefined) return "";
  if (typeof rawVal === "number") {
    if (!isFinite(rawVal) || rawVal < 0) return "";
    var numDigits = String(Math.floor(rawVal));
    return (numDigits.length > 0 && numDigits.length <= 6) ? numDigits.padStart(6, "0") : numDigits;
  }
  var txt = String(rawVal)
    .replace(/[\\u200B-\\u200D\\uFEFF\\u00A0]/g, "")
    .trim()
    .replace(/^'+/, "")
    .trim();
  if (!txt) return "";
  if (/^\\d{1,6}(?:[.,]0+)$/.test(txt)) {
    txt = txt.replace(/[.,]0+$/, "");
  }
  if (/^[\\d\\s.,-]+$/.test(txt)) {
    var onlyDigits = txt.replace(/\\D/g, "");
    if (onlyDigits.length > 0 && onlyDigits.length <= 6) {
      return onlyDigits.padStart(6, "0");
    }
    return onlyDigits;
  }
  return txt;
}

function verifyPackerPinWithLockout(ss, namaRaw, pinRaw) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const nama = String(namaRaw || "").replace(/\\s+/g, " ").trim();
    const pinInput = normalizePin6DigitsInGas(pinRaw);

    if (!nama || !pinInput) {
      return jsonResponse({ status: "error", success: false, message: "Nama dan PIN wajib diisi" });
    }

    const sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    const dataRange = sheetPacker.getDataRange();
    const data = dataRange.getValues();
    const displayData = dataRange.getDisplayValues();
    const cols = resolveDaftarPackerColumns(data[0]);

    let foundRowIndex = -1;
    let foundRow = null;
    let foundDisplayRow = null;
    const namaLower = nama.toLowerCase();
    for (let i = 1; i < data.length; i++) {
      const rowNama = String(data[i][cols.nama - 1] || "").replace(/\\s+/g, " ").trim();
      const rowStatus = String(data[i][cols.status - 1] || "Aktif").trim();
      if (rowNama.toLowerCase() === namaLower && rowStatus.toLowerCase() === "aktif") {
        foundRowIndex = i + 1;
        foundRow = data[i];
        foundDisplayRow = displayData[i] || data[i];
        break;
      }
    }

    if (!foundRow || foundRowIndex === -1) {
      writeLoginLog(ss, nama, "Packer", "PIN salah");
      return jsonResponse({ status: "error", success: false, message: "Nama packer tidak ditemukan atau nonaktif" });
    }

    const rawRole = String(foundRow[cols.peran - 1] || "").trim();
    const peran = rawRole.toLowerCase() === "admin" ? "Admin" : "Packer";

    const nowMs = Date.now();
    const rawGagal = Number(foundRow[cols.gagal - 1] || 0);
    const rawTerkunciVal = foundRow[cols.terkunci - 1];
    let lockedUntilMs = 0;

    if (rawTerkunciVal instanceof Date) {
      lockedUntilMs = rawTerkunciVal.getTime();
    } else if (rawTerkunciVal) {
      const parsedLock = parseDateTimeWibStringToMs(String(rawTerkunciVal));
      if (parsedLock > 0) lockedUntilMs = parsedLock;
    }

    if (lockedUntilMs > nowMs) {
      writeLoginLog(ss, nama, peran, "Terkunci");
      return jsonResponse({
        status: "locked",
        success: false,
        lockedUntil: lockedUntilMs,
        remainingAttempts: 0,
        message: "Akun terkunci sementara, coba lagi nanti atau hubungi admin"
      });
    }

    let currentGagal = (lockedUntilMs !== 0 && lockedUntilMs <= nowMs) ? 0 : (Number.isFinite(rawGagal) ? rawGagal : 0);
    const storedPinVal = normalizePin6DigitsInGas(foundRow[cols.pin - 1]);
    const storedPinDisp = normalizePin6DigitsInGas(foundDisplayRow[cols.pin - 1]);

    if (
      (storedPinVal && pinInput === storedPinVal) ||
      (storedPinDisp && pinInput === storedPinDisp) ||
      String(foundRow[cols.pin - 1] || "").trim() === pinInput
    ) {
      sheetPacker.getRange(foundRowIndex, cols.gagal).setValue(0);
      sheetPacker.getRange(foundRowIndex, cols.terkunci).setValue("");

      const canonicalName = String(foundRow[cols.nama - 1]).trim();
      const token = Utilities.getUuid() + "_" + Math.random().toString(36).slice(2, 10);
      const expiresAt = nowMs + SESSION_DURATION_MS;

      // [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Muat Foto Profil Saat Login]
      const fotoProfilId = String(foundRow[cols.fotoProfil - 1] || "").trim();
      let fotoProfilDataUrl = "";
      if (fotoProfilId) {
        try {
          const fotoFile = DriveApp.getFileById(fotoProfilId);
          const fotoBytes = fotoFile.getBlob().getBytes();
          fotoProfilDataUrl = "data:image/jpeg;base64," + Utilities.base64Encode(fotoBytes);
        } catch (e) {
          fotoProfilDataUrl = "";
        }
      }
      // [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Muat Foto Profil Saat Login]

      PropertiesService.getScriptProperties().setProperty("SESSION_" + token, JSON.stringify({
        nama: canonicalName,
        peran: peran,
        expiresAt: expiresAt
      }));

      writeLoginLog(ss, canonicalName, peran, "Berhasil");
      SpreadsheetApp.flush();

      return jsonResponse({
        status: "ok",
        success: true,
        nama: canonicalName,
        peran: peran,
        token: token,
        expiresAt: expiresAt,
        fotoProfilId: fotoProfilId,
        fotoProfilDataUrl: fotoProfilDataUrl
      });
    } else {
      const nextFailed = currentGagal + 1;
      const remaining = Math.max(0, MAX_PIN_ATTEMPTS - nextFailed);

      if (nextFailed >= MAX_PIN_ATTEMPTS) {
        const newLockUntilMs = nowMs + LOCK_DURATION_MS;
        const lockUntilFormatted = Utilities.formatDate(new Date(newLockUntilMs), "Asia/Jakarta", "dd/MM/yyyy HH:mm");
        sheetPacker.getRange(foundRowIndex, cols.gagal).setValue(nextFailed);
        sheetPacker.getRange(foundRowIndex, cols.terkunci).setValue(lockUntilFormatted);

        writeLoginLog(ss, nama, peran, "Terkunci");
        SpreadsheetApp.flush();

        return jsonResponse({
          status: "locked",
          success: false,
          lockedUntil: newLockUntilMs,
          remainingAttempts: 0,
          message: "Akun terkunci sementara, coba lagi nanti atau hubungi admin"
        });
      }

      sheetPacker.getRange(foundRowIndex, cols.gagal).setValue(nextFailed);
      sheetPacker.getRange(foundRowIndex, cols.terkunci).setValue("");
      writeLoginLog(ss, nama, peran, "PIN salah");
      SpreadsheetApp.flush();

      return jsonResponse({
        status: "invalid_pin",
        success: false,
        remainingAttempts: remaining,
        message: "PIN salah. Sisa percobaan: " + remaining + " kali."
      });
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * Buka kunci akun oleh Admin (mengosongkan kolom G dan mengisi kolom F dengan 0)
 */
function unlockPackerAccount(ss, targetNamaRaw) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    var data = sheetPacker.getDataRange().getValues();
    var cols = resolveDaftarPackerColumns(data[0]);
    var targetNama = String(targetNamaRaw || "").trim().toLowerCase();

    for (var i = 1; i < data.length; i++) {
      var rowNama = String(data[i][cols.nama - 1] || "").trim();
      if (rowNama.toLowerCase() === targetNama) {
        sheetPacker.getRange(i + 1, cols.gagal).setValue(0);
        sheetPacker.getRange(i + 1, cols.terkunci).setValue("");
        SpreadsheetApp.flush();
        return jsonResponse({
          status: "ok",
          message: "Kunci akun " + rowNama + " berhasil dibuka (Gagal Berturut = 0, Terkunci Sampai dikosongkan)."
        });
      }
    }
    return jsonResponse({ status: "error", message: "Nama packer tidak ditemukan" });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Validasi PIN 6 digit di Apps Script:
 * - Tepat 6 digit angka
 * - Tidak boleh semua digit sama (000000, 111111, ...)
 * - Tidak boleh berurutan naik atau turun (012345, 123456, 654321, ...)
 */
function validatePin6DigitsInGas(rawPin) {
  var cleanPin = String(rawPin || "").trim();
  if (!/^\\d{6}$/.test(cleanPin)) {
    return { valid: false, message: "PIN harus tepat 6 digit angka." };
  }
  if (/^(\\d)\\1{5}$/.test(cleanPin)) {
    return { valid: false, message: "PIN tidak boleh semua digit sama (misalnya 000000)." };
  }
  var digits = cleanPin.split("").map(Number);
  var isAsc = true;
  var isDesc = true;
  for (var i = 1; i < digits.length; i++) {
    if (digits[i] - digits[i - 1] !== 1) isAsc = false;
    if (digits[i] - digits[i - 1] !== -1) isDesc = false;
  }
  if (isAsc || isDesc) {
    return { valid: false, message: "PIN tidak boleh berurutan (misalnya 123456 atau 654321)." };
  }
  return { valid: true, cleanPin: cleanPin };
}

/**
 * BUKTI PIN TIDAK IKUT DALAM DATA DAFTAR ANGGOTA:
 * Fungsi ini mengembalikan daftar anggota untuk sub-halaman "Kelola peran & kunci akun"
 * TANPA menyertakan properti 'pin'.
 */
function getPackerRolesWithoutPin(ss) {
  var sheet = ss.getSheetByName(TAB_DAFTAR_PACKER);
  if (!sheet) return [];
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  var cols = resolveDaftarPackerColumns(data[0]);
  var nowMs = Date.now();
  var list = [];

  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var nama = String(row[cols.nama - 1] || "").trim();
    if (!nama) continue;
    var rawRole = String(row[cols.peran - 1] || "").trim();
    var normalizedPeran = rawRole.toLowerCase() === "admin" ? "Admin" : "Packer";
    var rawStatus = String(row[cols.status - 1] || "Aktif").trim();
    var status = rawStatus.toLowerCase() === "nonaktif" ? "Nonaktif" : "Aktif";
    var tgl = row[cols.tanggal - 1] instanceof Date
      ? Utilities.formatDate(row[cols.tanggal - 1], "Asia/Jakarta", "dd/MM/yyyy HH:mm")
      : String(row[cols.tanggal - 1] || "").trim();
    var gagal = Number(row[cols.gagal - 1] || 0);
    var rawTerkunci = row[cols.terkunci - 1];
    var terkunciStr = rawTerkunci instanceof Date
      ? Utilities.formatDate(rawTerkunci, "Asia/Jakarta", "dd/MM/yyyy HH:mm")
      : String(rawTerkunci || "").trim();
    var lockedUntilMs = rawTerkunci instanceof Date
      ? rawTerkunci.getTime()
      : parseDateTimeWibStringToMs(terkunciStr);

    list.push({
      nama: nama,
      peran: rawRole,
      normalizedPeran: normalizedPeran,
      status: status,
      tanggalDitambahkan: tgl,
      gagalBerturut: gagal,
      terkunciSampai: terkunciStr,
      isLocked: lockedUntilMs > nowMs
    });
  }
  return list;
}

/**
 * Tambah anggota baru oleh Admin (validasi nama 2-30 karakter unik case-insensitive,
 * validasi PIN 6 digit, kolom PIN berformat teks '@', dan catat ke "Log Kejadian" tanpa isi PIN)
 */
function addPackerByAdmin(ss, actorAdminName, rawNama, rawPin, rawPeran) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var cleanNama = String(rawNama || "").trim();
    if (cleanNama.length < 2 || cleanNama.length > 30) {
      return jsonResponse({ status: "error", message: "Nama anggota harus 2 sampai 30 karakter." });
    }

    var pinCheck = validatePin6DigitsInGas(rawPin);
    if (!pinCheck.valid) {
      return jsonResponse({ status: "error", message: pinCheck.message });
    }

    var sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    var data = sheetPacker.getDataRange().getValues();
    var cols = resolveDaftarPackerColumns(data[0]);
    var lower = cleanNama.toLowerCase();

    for (var i = 1; i < data.length; i++) {
      var existingNama = String(data[i][cols.nama - 1] || "").trim();
      if (existingNama.toLowerCase() === lower) {
        return jsonResponse({ status: "error", message: 'Nama anggota "' + cleanNama + '" sudah ada. Gunakan nama lain.' });
      }
    }

    var peran = String(rawPeran || "Packer").trim().toLowerCase() === "admin" ? "Admin" : "Packer";
    var nowWib = Utilities.formatDate(new Date(), "Asia/Jakarta", "dd/MM/yyyy HH:mm");
    var nextRow = sheetPacker.getLastRow() + 1;

    sheetPacker.getRange(nextRow, cols.nama).setNumberFormat("@").setValue(cleanNama);
    // Kolom PIN berformat teks "@" agar angka 0 di depan tidak hilang
    sheetPacker.getRange(nextRow, cols.pin).setNumberFormat("@").setValue(pinCheck.cleanPin);
    sheetPacker.getRange(nextRow, cols.peran).setValue(peran);
    sheetPacker.getRange(nextRow, cols.status).setValue("Aktif");
    sheetPacker.getRange(nextRow, cols.tanggal).setNumberFormat("@").setValue(nowWib);
    sheetPacker.getRange(nextRow, cols.gagal).setValue(0);
    sheetPacker.getRange(nextRow, cols.terkunci).setValue("");
    sheetPacker.getRange(nextRow, cols.fotoProfil).setNumberFormat("@").setValue("");

    writeLogKejadian(
      ss,
      actorAdminName,
      "Tambah anggota",
      "-",
      "-",
      "Anggota baru ditambahkan: " + cleanNama + " (Peran: " + peran + ", Status: Aktif)"
    );
    SpreadsheetApp.flush();

    return jsonResponse({
      status: "ok",
      message: "Anggota " + cleanNama + " berhasil ditambahkan.",
      packers: getPackerRolesWithoutPin(ss)
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Pendaftaran mandiri anggota baru dari layar awal (Nama + PIN 6 digit).
 * KEAMANAN: Peran SELALU ditetapkan "Packer" di sisi server (tidak pernah menerima peran dari input).
 * PIN disimpan sebagai teks "@" agar 0 di depan tidak hilang dan TIDAK PERNAH dicatat di log.
 */
function registerPackerSelfService(ss, rawNama, rawPin) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var cleanNama = String(rawNama || "").trim();
    if (cleanNama.length < 2 || cleanNama.length > 30) {
      return jsonResponse({ status: "error", success: false, message: "Nama anggota harus 2 sampai 30 karakter." });
    }

    var pinCheck = validatePin6DigitsInGas(rawPin);
    if (!pinCheck.valid) {
      return jsonResponse({ status: "error", success: false, message: pinCheck.message });
    }

    var sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    var data = sheetPacker.getDataRange().getValues();
    var cols = resolveDaftarPackerColumns(data[0]);
    var lower = cleanNama.toLowerCase();

    for (var i = 1; i < data.length; i++) {
      var existingNama = String(data[i][cols.nama - 1] || "").trim();
      if (existingNama.toLowerCase() === lower) {
        return jsonResponse({ status: "error", success: false, message: 'Nama anggota "' + cleanNama + '" sudah terdaftar. Gunakan nama lain atau masuk dengan akun tersebut.' });
      }
    }

    var peran = "Packer";
    var nowMs = Date.now();
    var nowWib = Utilities.formatDate(new Date(nowMs), "Asia/Jakarta", "dd/MM/yyyy HH:mm");
    var nextRow = sheetPacker.getLastRow() + 1;

    sheetPacker.getRange(nextRow, cols.nama).setNumberFormat("@").setValue(cleanNama);
    sheetPacker.getRange(nextRow, cols.pin).setNumberFormat("@").setValue(pinCheck.cleanPin);
    sheetPacker.getRange(nextRow, cols.peran).setValue(peran);
    sheetPacker.getRange(nextRow, cols.status).setValue("Aktif");
    sheetPacker.getRange(nextRow, cols.tanggal).setNumberFormat("@").setValue(nowWib);
    sheetPacker.getRange(nextRow, cols.gagal).setValue(0);
    sheetPacker.getRange(nextRow, cols.terkunci).setValue("");
    sheetPacker.getRange(nextRow, cols.fotoProfil).setNumberFormat("@").setValue("");

    var token = Utilities.getUuid() + "_" + Math.random().toString(36).slice(2, 10);
    var expiresAt = nowMs + SESSION_DURATION_MS;
    PropertiesService.getScriptProperties().setProperty("SESSION_" + token, JSON.stringify({
      nama: cleanNama,
      peran: peran,
      expiresAt: expiresAt
    }));

    writeLogKejadian(
      ss,
      cleanNama,
      "Tambah anggota",
      "-",
      "-",
      "Pendaftaran mandiri sebagai Packer (Status: Aktif)"
    );
    writeLoginLog(ss, cleanNama, peran, "Berhasil");
    SpreadsheetApp.flush();

    return jsonResponse({
      status: "ok",
      success: true,
      nama: cleanNama,
      peran: peran,
      token: token,
      expiresAt: expiresAt,
      fotoProfilId: "",
      fotoProfilDataUrl: "",
      onboardingCompleted: false,
      packers: getActivePackerNamesOnly(ss),
      message: "Pendaftaran berhasil. Selamat datang, " + cleanNama + "!"
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Ambil PIN 1 anggota khusus saat layar detail anggota dibuka oleh Admin (token Admin sudah terverifikasi).
 * Mencatat "Lihat PIN" di tab "Log Kejadian" TANPA menuliskan isi PIN-nya.
 */
function getPackerPinForAdminDetail(ss, actorAdminName, targetNamaRaw) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    var data = sheetPacker.getDataRange().getDisplayValues();
    var cols = resolveDaftarPackerColumns(data[0]);
    var targetLower = String(targetNamaRaw || "").trim().toLowerCase();

    for (var i = 1; i < data.length; i++) {
      var rNama = String(data[i][cols.nama - 1] || "").replace(/\\s+/g, " ").trim();
      if (rNama.toLowerCase() === targetLower) {
        var rawPin = normalizePin6DigitsInGas(data[i][cols.pin - 1]);
        writeLogKejadian(
          ss,
          actorAdminName,
          "Lihat PIN",
          "-",
          "-",
          "Admin " + actorAdminName + " melihat PIN anggota " + rNama
        );
        SpreadsheetApp.flush();
        return jsonResponse({
          status: "ok",
          nama: rNama,
          pin: rawPin
        });
      }
    }
    return jsonResponse({ status: "error", message: "Nama anggota tidak ditemukan." });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Ubah PIN anggota oleh Admin (validasi 6 digit, simpan sebagai teks "@", reset kunci akun, dan catat "Ubah PIN" tanpa isi PIN)
 */
function updatePackerPinByAdmin(ss, actorAdminName, targetNamaRaw, newPinRaw) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var pinCheck = validatePin6DigitsInGas(newPinRaw);
    if (!pinCheck.valid) {
      return jsonResponse({ status: "error", message: pinCheck.message });
    }

    var sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    var data = sheetPacker.getDataRange().getValues();
    var cols = resolveDaftarPackerColumns(data[0]);
    var targetLower = String(targetNamaRaw || "").replace(/\\s+/g, " ").trim().toLowerCase();

    for (var i = 1; i < data.length; i++) {
      var rNama = String(data[i][cols.nama - 1] || "").replace(/\\s+/g, " ").trim();
      if (rNama.toLowerCase() === targetLower) {
        sheetPacker.getRange(i + 1, cols.pin).setNumberFormat("@").setValue(pinCheck.cleanPin);
        sheetPacker.getRange(i + 1, cols.gagal).setValue(0);
        sheetPacker.getRange(i + 1, cols.terkunci).setValue("");
        writeLogKejadian(
          ss,
          actorAdminName,
          "Ubah PIN",
          "-",
          "-",
          "PIN anggota " + rNama + " diperbarui oleh " + actorAdminName
        );
        SpreadsheetApp.flush();
        return jsonResponse({
          status: "ok",
          nama: rNama,
          pin: pinCheck.cleanPin,
          message: "PIN " + rNama + " berhasil diperbarui."
        });
      }
    }
    return jsonResponse({ status: "error", message: "Nama anggota tidak ditemukan." });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Ubah Peran / Status oleh Admin + cegah pencabutan Admin aktif terakhir + catat ke "Log Kejadian"
 */
function updatePackerRoleOrStatus(ss, actorAdminName, targetNamaRaw, newPeranRaw, newStatusRaw) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    var data = sheetPacker.getDataRange().getValues();
    var cols = resolveDaftarPackerColumns(data[0]);
    var targetNama = String(targetNamaRaw || "").trim().toLowerCase();

    var targetIndex = -1;
    var activeAdminsCount = 0;

    for (var i = 1; i < data.length; i++) {
      var rNama = String(data[i][cols.nama - 1] || "").trim();
      var rPeran = String(data[i][cols.peran - 1] || "").trim().toLowerCase() === "admin" ? "Admin" : "Packer";
      var rStatus = String(data[i][cols.status - 1] || "Aktif").trim().toLowerCase() === "nonaktif" ? "Nonaktif" : "Aktif";
      if (rNama.toLowerCase() === targetNama) {
        targetIndex = i;
      }
      if (rPeran === "Admin" && rStatus === "Aktif") {
        activeAdminsCount++;
      }
    }

    if (targetIndex === -1) {
      return jsonResponse({ status: "error", message: "Nama packer tidak ditemukan" });
    }

    var currentRow = data[targetIndex];
    var canonicalNama = String(currentRow[cols.nama - 1]).trim();
    var oldPeran = String(currentRow[cols.peran - 1] || "").trim().toLowerCase() === "admin" ? "Admin" : "Packer";
    var oldStatus = String(currentRow[cols.status - 1] || "Aktif").trim().toLowerCase() === "nonaktif" ? "Nonaktif" : "Aktif";

    var nextPeran = newPeranRaw !== undefined
      ? (String(newPeranRaw).trim().toLowerCase() === "admin" ? "Admin" : "Packer")
      : oldPeran;
    var nextStatus = newStatusRaw !== undefined
      ? (String(newStatusRaw).trim().toLowerCase() === "nonaktif" ? "Nonaktif" : "Aktif")
      : oldStatus;

    if (oldPeran === "Admin" && oldStatus === "Aktif" && (nextPeran !== "Admin" || nextStatus !== "Aktif")) {
      if (activeAdminsCount <= 1) {
        return jsonResponse({
          status: "error",
          message: "Penolakan: Admin aktif terakhir tidak boleh diubah menjadi Packer atau dinonaktifkan."
        });
      }
    }

    sheetPacker.getRange(targetIndex + 1, cols.peran).setValue(nextPeran);
    sheetPacker.getRange(targetIndex + 1, cols.status).setValue(nextStatus);

    if (oldPeran !== nextPeran) {
      writeLogKejadian(
        ss,
        actorAdminName,
        "Ubah peran",
        "-",
        "-",
        "Peran " + canonicalNama + " diubah dari " + oldPeran + " menjadi " + nextPeran
      );
    }

    if (oldStatus !== nextStatus) {
      writeLogKejadian(
        ss,
        actorAdminName,
        nextStatus === "Aktif" ? "Aktifkan anggota" : "Nonaktifkan anggota",
        "-",
        "-",
        "Status " + canonicalNama + " diubah dari " + oldStatus + " menjadi " + nextStatus
      );
    }

    SpreadsheetApp.flush();
    return jsonResponse({
      status: "ok",
      message: "Data " + canonicalNama + " berhasil diperbarui."
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Hapus akun karyawan yang sudah Nonaktif dari tab "Daftar Packer" TANPA menghapus riwayat scan/packing/pickup/retur.
 */
function deleteInactivePackerAccount(ss, actorAdminName, targetNamaRaw) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    var data = sheetPacker.getDataRange().getValues();
    var cols = resolveDaftarPackerColumns(data[0]);
    var targetNama = String(targetNamaRaw || "").trim().toLowerCase();

    var targetIndex = -1;
    var activeAdminsCount = 0;

    for (var i = 1; i < data.length; i++) {
      var rNama = String(data[i][cols.nama - 1] || "").trim();
      var rPeran = String(data[i][cols.peran - 1] || "").trim().toLowerCase() === "admin" ? "Admin" : "Packer";
      var rStatus = String(data[i][cols.status - 1] || "Aktif").trim().toLowerCase() === "nonaktif" ? "Nonaktif" : "Aktif";
      if (rNama.toLowerCase() === targetNama) {
        targetIndex = i;
      }
      if (rPeran === "Admin" && rStatus === "Aktif") {
        activeAdminsCount++;
      }
    }

    if (targetIndex === -1) {
      return jsonResponse({ status: "error", message: "Nama karyawan tidak ditemukan." });
    }

    var currentRow = data[targetIndex];
    var canonicalNama = String(currentRow[cols.nama - 1]).trim();
    var oldPeran = String(currentRow[cols.peran - 1] || "").trim().toLowerCase() === "admin" ? "Admin" : "Packer";
    var oldStatus = String(currentRow[cols.status - 1] || "Aktif").trim().toLowerCase() === "nonaktif" ? "Nonaktif" : "Aktif";

    if (canonicalNama.toLowerCase() === String(actorAdminName || "").trim().toLowerCase()) {
      return jsonResponse({ status: "error", message: "Anda tidak dapat menghapus akun Anda sendiri." });
    }
    if (oldStatus === "Aktif") {
      return jsonResponse({ status: "error", message: "Hanya karyawan berstatus Nonaktif yang boleh dihapus." });
    }
    if (oldPeran === "Admin" && oldStatus === "Aktif" && activeAdminsCount <= 1) {
      return jsonResponse({ status: "error", message: "Admin aktif terakhir tidak boleh dihapus." });
    }

    sheetPacker.deleteRow(targetIndex + 1);
    writeLogKejadian(
      ss,
      actorAdminName,
      "Hapus akun karyawan",
      "-",
      "-",
      "Akun nonaktif " + canonicalNama + " dihapus oleh " + actorAdminName + " (data scan tetap tersimpan)"
    );
    SpreadsheetApp.flush();

    return jsonResponse({
      status: "ok",
      schemaVersion: GAS_SCHEMA_VERSION,
      message: "Akun " + canonicalNama + " berhasil dihapus. Riwayat scan tetap aman.",
      packers: getSafePackerRolesForAdmin(ss)
    });
  } finally {
    lock.releaseLock();
  }
}

// [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Simpan Foto Profil 256x256 JPEG ke Folder "Foto Profil" & Kolom ke-8]
/**
 * Menyimpan foto profil (256x256 piksel JPEG) ke folder Google Drive "Foto Profil"
 * (satu file per orang, foto baru menggantikan foto lama) dan mencatat ID file-nya
 * di kolom ke-8 "Foto Profil" pada tab "Daftar Packer".
 * Perubahan foto profil TIDAK dicatat di Log Kejadian.
 */
function updateOwnProfilePhotoInDriveAndSheet(ss, actorNameRaw, rawImageDataUrl, optDriveRootFolderName, optDriveRootFolderId) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var actorName = String(actorNameRaw || "").trim();
    if (!actorName) {
      return jsonResponse({ status: "error", message: "Nama pengguna tidak valid." });
    }

    var rawStr = String(rawImageDataUrl || "").trim();
    if (!rawStr) {
      return jsonResponse({ status: "error", message: "Data foto tidak boleh kosong." });
    }

    var base64Part = rawStr;
    var commaIdx = rawStr.indexOf(",");
    if (commaIdx !== -1) {
      base64Part = rawStr.substring(commaIdx + 1);
    }

    var sheetPacker = ss.getSheetByName(TAB_DAFTAR_PACKER);
    if (!sheetPacker) {
      return jsonResponse({ status: "error", message: "Tab Daftar Packer tidak ditemukan." });
    }

    var data = sheetPacker.getDataRange().getValues();
    var cols = resolveDaftarPackerColumns(data[0]);
    var targetRowIndex = -1;
    var canonicalNama = "";
    var oldFileId = "";

    for (var i = 1; i < data.length; i++) {
      var rNama = String(data[i][cols.nama - 1] || "").trim();
      if (rNama.toLowerCase() === actorName.toLowerCase()) {
        targetRowIndex = i + 1;
        canonicalNama = rNama;
        oldFileId = String(data[i][cols.fotoProfil - 1] || "").trim();
        break;
      }
    }

    if (targetRowIndex === -1) {
      return jsonResponse({ status: "error", message: "Akun tidak ditemukan di Daftar Packer." });
    }

    var rootFolder = getOrCreateRootFolder(
      optDriveRootFolderName || "",
      optDriveRootFolderId || ""
    );
    var profileFolder = getOrCreateSubFolder(rootFolder, "Foto Profil");
    var fileName = "FotoProfil_" + sanitizeFolderName(canonicalNama) + ".jpg";

    // Hapus/buang foto lama jika ada (satu file per orang, foto baru menggantikan foto lama)
    if (oldFileId) {
      try {
        DriveApp.getFileById(oldFileId).setTrashed(true);
      } catch (e) {}
    }
    try {
      var existingFiles = profileFolder.getFilesByName(fileName);
      while (existingFiles.hasNext()) {
        existingFiles.next().setTrashed(true);
      }
    } catch (e) {}

    var decodedBytes = safeBase64DecodeInGas(base64Part);
    var blob = Utilities.newBlob(decodedBytes, "image/jpeg", fileName);
    var newFile = profileFolder.createFile(blob);
    ensureDriveFileAccessibleInGas(newFile, ss);
    var newFileId = newFile.getId();

    sheetPacker.getRange(targetRowIndex, cols.fotoProfil).setNumberFormat("@").setValue(newFileId);
    SpreadsheetApp.flush();

    var dataUrlOut = rawStr.indexOf("data:image/") === 0
      ? rawStr
      : ("data:image/jpeg;base64," + base64Part);

    return jsonResponse({
      status: "ok",
      nama: canonicalNama,
      fotoProfilId: newFileId,
      fotoProfilDataUrl: dataUrlOut,
      message: "Foto profil berhasil diperbarui."
    });
  } finally {
    lock.releaseLock();
  }
}
// [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Simpan Foto Profil 256x256 JPEG ke Folder "Foto Profil" & Kolom ke-8]

function parseDateTimeWibStringToMs(str) {
  var m = String(str || "").trim().match(/^(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})\\s+(\\d{1,2}):(\\d{1,2})/);
  if (!m) return 0;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]), Number(m[5]), 0).getTime();
}

/**
 * Catat aktivitas login ke tab "Log Login" (5 Kolom: Tanggal, Jam, Nama Packer, Peran, Hasil)
 */
function writeLoginLog(ss, namaPacker, peran, hasil) {
  const sheetLog = ss.getSheetByName(TAB_LOG_LOGIN);
  if (!sheetLog) return;
  const now = new Date();
  const jam = Utilities.formatDate(now, "Asia/Jakarta", "HH:mm");
  const nextRow = sheetLog.getLastRow() + 1;
  sheetLog.getRange(nextRow, 1).setValue(now).setNumberFormat("dd/mm/yyyy");
  sheetLog.getRange(nextRow, 2, 1, 4).setValues([[jam, namaPacker, peran || "Packer", hasil]]);
}

function readLoginLogRows(ss) {
  const sheetLog = ss.getSheetByName(TAB_LOG_LOGIN);
  if (!sheetLog) return [];
  const data = sheetLog.getDataRange().getValues();
  if (data.length <= 1) return [];
  const logs = [];
  for (let i = data.length - 1; i >= 1; i--) {
    const r = data[i];
    const tgl = r[0] instanceof Date
      ? Utilities.formatDate(r[0], "Asia/Jakarta", "dd/MM/yyyy")
      : String(r[0] || "").trim();
    logs.push({
      tanggal: tgl,
      jam: String(r[1] || "").trim(),
      namaPacker: String(r[2] || "").trim(),
      peran: String(r[3] || "Packer").trim(),
      hasil: String(r[4] || "").trim()
    });
  }
  return logs;
}

function parseToSheetDateObject(dateStr) {
  var raw = String(dateStr || "").trim();
  var dmy = raw.match(/^(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})$/);
  if (dmy) {
    return new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]), 12, 0, 0);
  }
  var ymd = raw.match(/^(\\d{4})-(\\d{1,2})-(\\d{1,2})$/);
  if (ymd) {
    return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 12, 0, 0);
  }
  return new Date();
}

// [AWAL BAGIAN YANG DIGANTI DI Google Apps Script: Penulisan & Pembacaan "Jam Packing" (HH:mm WIB Saat Scan Mulai Rekam) Berdasarkan Nama Header]
function normalizeTimeHHMMInGas(rawVal) {
  if (!rawVal) return "";
  if (rawVal instanceof Date) {
    return Utilities.formatDate(rawVal, "Asia/Jakarta", "HH:mm");
  }
  var str = String(rawVal || "").trim();
  var m = str.match(/^(\\d{1,2})[:.](\\d{2})(?:[:.]\\d{2})?$/);
  if (!m) return "";
  var hh = Number(m[1]);
  var mm = Number(m[2]);
  if (isNaN(hh) || isNaN(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return "";
  return (hh < 10 ? "0" + hh : String(hh)) + ":" + (mm < 10 ? "0" + mm : String(mm));
}

/**
 * Tulis ke tab "Data Packing" (9 Kolom) dengan LockService berdasarkan NAMA HEADER:
 * - Kolom "Jam Packing" diisi dengan waktu saat packer scan untuk mulai merekam (format HH:mm 24 jam, WIB),
 *   bukan waktu selesai upload (video dari antrean upload tertunda tetap memakai jam saat scan dimulai).
 * - Kolom "Jam Packing" di Google Sheet diformat sebagai jam ("HH:mm") agar bisa diurutkan.
 * - Kolom "Product" & "Ceklis Produk" (Kolom H & I) diisi secara realtime saat produk terbaca & dicek.
 * - Kolom yang tidak diketahui dibiarkan KOSONG ("") — tidak pernah diisi "-" atau "N/A".
 * - Format teks biasa (@) diterapkan pada sel Nomor Order & Nomor Resi agar angka diawali 0
 *   atau 15+ digit tersimpan utuh sebagai teks.
 */
function writeToDataPackingSheet(ss, meta, fileUrl) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    var sheetPacking = ss.getSheetByName(TAB_DATA_PACKING);
    if (!sheetPacking) return { updatedRows: 0, appendedNewRow: false };

    var headers = sheetPacking.getRange(1, 1, 1, Math.max(9, sheetPacking.getLastColumn())).getValues()[0];
    var colTanggalInit = findColumnIndexByHeader(headers, ["tanggal packing", "tgl packing", "tanggal"]);
    var colJamInit = findColumnIndexByHeader(headers, ["jam packing", "waktu packing", "jam"]);
    if (colJamInit === -1) {
      var insertAfter = colTanggalInit > 0 ? colTanggalInit : 4;
      sheetPacking.insertColumnAfter(insertAfter);
      sheetPacking.getRange(1, insertAfter + 1).setValue("Jam Packing")
        .setFontWeight("bold")
        .setBackground("#0f172a")
        .setFontColor("#ffffff");
    }

    var data = sheetPacking.getDataRange().getValues();
    var displayData = sheetPacking.getDataRange().getDisplayValues();
    var richValues = sheetPacking.getDataRange().getRichTextValues();
    headers = data.length > 0 ? data[0] : [
      "Nomor Order",
      "Nomor Resi",
      "Nama Packer",
      "Tanggal Packing",
      "Jam Packing",
      "Link Video",
      "Perangkat",
      "Product",
      "Ceklis Produk"
    ];

    var colOrder = findColumnIndexByHeader(headers, ["nomor order", "no order", "order id"]);
    var colResi = findColumnIndexByHeader(headers, ["nomor resi", "no resi", "resi", "awb"]);
    var colPacker = findColumnIndexByHeader(headers, ["nama packer", "packer"]);
    var colTanggal = findColumnIndexByHeader(headers, ["tanggal packing", "tgl packing", "tanggal"]);
    var colJam = findColumnIndexByHeader(headers, ["jam packing", "waktu packing", "jam"]);
    var colLink = findColumnIndexByHeader(headers, ["link video", "video", "link drive"]);
    var colPerangkat = findColumnIndexByHeader(headers, ["perangkat", "nama perangkat", "device"]);
    if (colPerangkat === -1) {
      colPerangkat = findLastNonEmptyHeaderColumnInGas(sheetPacking, 9) + 1;
      sheetPacking.getRange(1, colPerangkat).setValue("Perangkat").setFontWeight("bold").setBackground("#0f172a").setFontColor("#ffffff");
    }
    var colProduct = findColumnIndexByHeader(headers, ["product", "produk", "nama produk"]);
    if (colProduct === -1) {
      colProduct = findLastNonEmptyHeaderColumnInGas(sheetPacking, 9) + 1;
      sheetPacking.getRange(1, colProduct).setValue("Product").setFontWeight("bold").setBackground("#0f172a").setFontColor("#ffffff");
    }
    var colCeklis = findColumnIndexByHeader(headers, ["ceklis produk", "ceklis", "checklist"]);
    if (colCeklis === -1) {
      colCeklis = findLastNonEmptyHeaderColumnInGas(sheetPacking, 9) + 1;
      sheetPacking.getRange(1, colCeklis).setValue("Ceklis Produk").setFontWeight("bold").setBackground("#0f172a").setFontColor("#ffffff");
    }

    if (colPacker === -1 || colTanggal === -1 || colLink === -1) {
      return { updatedRows: 0, appendedNewRow: false };
    }

    var rawOrderMeta = String(meta.nomorOrder || "").trim();
    var targetOrderRaw = rawOrderMeta === "-" ? "" : rawOrderMeta;
    var targetOrderList = targetOrderRaw.split(",").map(function(s) { return s.trim().toLowerCase(); }).filter(Boolean);

    var rawResiMeta = String(meta.nomorResi || "").trim();
    var targetResiClean = rawResiMeta === "-" ? "" : rawResiMeta;
    var targetResi = targetResiClean.toLowerCase();

    var targetScan = String(meta.scannedCode || "").trim().toLowerCase();

    var packerStarted = String(meta.namaPacker || "").trim();
    var perangkatStarted = String(meta.perangkat || "").trim();
    var productText = String(meta.product || "").trim();
    var ceklisText = String(meta.ceklisProduk || "").trim();
    var tanggalDateObj = parseToSheetDateObject(meta.tanggalPackingStarted || meta.tanggal || "");
    var jamStartedHHMM = normalizeTimeHHMMInGas(meta.jamPackingStarted || meta.jamMulai || "");

    var richLink = null;
    if (fileUrl) {
      richLink = SpreadsheetApp.newRichTextValue()
        .setText("Lihat video")
        .setLinkUrl(fileUrl)
        .build();
    }

    var matchedRowNumbers = [];
    var oldVideoLinks = [];

    for (var r = 1; r < data.length; r++) {
      var row = data[r];
      var dRow = displayData[r] || row;
      var rowOrder = colOrder > 0 ? String(dRow[colOrder - 1] || row[colOrder - 1] || "").trim().toLowerCase() : "";
      var rowResi = colResi > 0 ? String(dRow[colResi - 1] || row[colResi - 1] || "").trim().toLowerCase() : "";

      var isMatch =
        (targetOrderList.length > 0 && (targetOrderList.indexOf(rowOrder) !== -1 || targetOrderList.indexOf(rowResi) !== -1)) ||
        (targetResi && (rowResi === targetResi || rowOrder === targetResi)) ||
        (!meta.isManualInput && targetScan && (rowOrder === targetScan || rowResi === targetScan));

      if (isMatch) {
        matchedRowNumbers.push(r + 1);
        if (colLink > 0) {
          var richCell = richValues[r][colLink - 1];
          var existingUrl = (richCell && richCell.getLinkUrl()) ? richCell.getLinkUrl() : String(row[colLink - 1] || "").trim();
          if (existingUrl && existingUrl !== "Lihat video" && oldVideoLinks.indexOf(existingUrl) === -1) {
            oldVideoLinks.push(existingUrl);
          }
        }
      }
    }

    var previousUrlToLog = oldVideoLinks.length > 0 ? oldVideoLinks.join(", ") : (meta.previousVideoUrl || "");

    if (matchedRowNumbers.length > 0) {
      for (var i = 0; i < matchedRowNumbers.length; i++) {
        var sheetRow = matchedRowNumbers[i];
        if (colOrder > 0 && targetOrderList.length === 1) {
          var curOrd = String(displayData[sheetRow - 1][colOrder - 1] || "").trim();
          if (!curOrd && targetOrderRaw) {
            sheetPacking.getRange(sheetRow, colOrder).setNumberFormat("@").setValue(targetOrderRaw);
          }
        }
        if (colResi > 0 && targetResiClean) {
          var curResi = String(displayData[sheetRow - 1][colResi - 1] || "").trim();
          if (!curResi) {
            sheetPacking.getRange(sheetRow, colResi).setNumberFormat("@").setValue(targetResiClean);
          }
        }
        if (packerStarted) sheetPacking.getRange(sheetRow, colPacker).setValue(packerStarted);
        if (meta.tanggalPackingStarted || meta.tanggal) {
          sheetPacking.getRange(sheetRow, colTanggal).setValue(tanggalDateObj).setNumberFormat("dd/mm/yyyy");
        }
        if (colJam > 0 && jamStartedHHMM) {
          sheetPacking.getRange(sheetRow, colJam).setValue(jamStartedHHMM).setNumberFormat("HH:mm");
        }
        if (richLink) {
          sheetPacking.getRange(sheetRow, colLink).setRichTextValue(richLink);
        }
        if (colPerangkat > 0 && perangkatStarted) {
          sheetPacking.getRange(sheetRow, colPerangkat).setNumberFormat("@").setValue(perangkatStarted);
        }
        if (colProduct > 0 && productText) {
          sheetPacking.getRange(sheetRow, colProduct).setNumberFormat("@").setValue(productText);
        }
        if (colCeklis > 0 && ceklisText) {
          sheetPacking.getRange(sheetRow, colCeklis).setNumberFormat("@").setValue(ceklisText);
        }
      }

      SpreadsheetApp.flush();
      return { updatedRows: matchedRowNumbers.length, appendedNewRow: false, previousVideoUrl: previousUrlToLog };
    }

    var finalOrder = targetOrderRaw;
    var finalResi = targetResiClean;
    if (!finalOrder && !finalResi && targetScan) {
      finalResi = String(meta.scannedCode || "").trim();
    }
    if (!finalOrder && !finalResi) {
      return { updatedRows: 0, appendedNewRow: false };
    }

    var newRowNum = sheetPacking.getLastRow() + 1;
    if (colOrder > 0) sheetPacking.getRange(newRowNum, colOrder).setNumberFormat("@").setValue(finalOrder);
    if (colResi > 0) sheetPacking.getRange(newRowNum, colResi).setNumberFormat("@").setValue(finalResi);
    sheetPacking.getRange(newRowNum, colPacker).setValue(packerStarted);
    sheetPacking.getRange(newRowNum, colTanggal).setValue(tanggalDateObj).setNumberFormat("dd/mm/yyyy");
    if (colJam > 0 && jamStartedHHMM) {
      sheetPacking.getRange(newRowNum, colJam).setValue(jamStartedHHMM).setNumberFormat("HH:mm");
    }
    if (richLink) sheetPacking.getRange(newRowNum, colLink).setRichTextValue(richLink);
    if (colPerangkat > 0) sheetPacking.getRange(newRowNum, colPerangkat).setNumberFormat("@").setValue(perangkatStarted);
    if (colProduct > 0 && productText) sheetPacking.getRange(newRowNum, colProduct).setNumberFormat("@").setValue(productText);
    if (colCeklis > 0 && ceklisText) sheetPacking.getRange(newRowNum, colCeklis).setNumberFormat("@").setValue(ceklisText);

    SpreadsheetApp.flush();
    return { updatedRows: 1, appendedNewRow: true };
  } finally {
    lock.releaseLock();
  }
}

function writeLogKejadian(ss, namaPacker, jenis, nomorOrder, nomorResi, keterangan) {
  var sheet = ss.getSheetByName(TAB_LOG_KEJADIAN);
  if (!sheet) return;
  var waktuWib = Utilities.formatDate(new Date(), "Asia/Jakarta", "dd/MM/yyyy HH:mm");
  sheet.appendRow([
    waktuWib,
    String(namaPacker || "Packer"),
    String(jenis || "Batal rekaman"),
    String(nomorOrder || "-"),
    String(nomorResi || "-"),
    String(keterangan || "-")
  ]);
}

function readLogKejadianRows(ss) {
  var sheet = ss.getSheetByName(TAB_LOG_KEJADIAN);
  if (!sheet) return [];
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  var logs = [];
  for (var i = data.length - 1; i >= 1; i--) {
    var r = data[i];
    var waktuStr = r[0] instanceof Date
      ? Utilities.formatDate(r[0], "Asia/Jakarta", "dd/MM/yyyy HH:mm")
      : String(r[0] || "").trim();
    logs.push({
      waktu: waktuStr,
      namaPacker: String(r[1] || "").trim(),
      jenis: String(r[2] || "").trim(),
      nomorOrder: String(r[3] || "").trim(),
      nomorResi: String(r[4] || "").trim(),
      keterangan: String(r[5] || "").trim()
    });
  }
  return logs;
}

function readDataPackingRows(ss) {
  const sheet = ss.getSheetByName(TAB_DATA_PACKING);
  if (!sheet) return [];

  const data = sheet.getDataRange().getValues();
  const displayData = sheet.getDataRange().getDisplayValues();
  const richValues = sheet.getDataRange().getRichTextValues();
  if (data.length <= 1) return [];

  const headers = data[0];
  const colOrder = findColumnIndexByHeader(headers, ["nomor order", "no order", "order id"]);
  const colResi = findColumnIndexByHeader(headers, ["nomor resi", "no resi", "resi", "awb"]);
  const colPacker = findColumnIndexByHeader(headers, ["nama packer", "packer"]);
  const colTanggal = findColumnIndexByHeader(headers, ["tanggal packing", "tgl packing", "tanggal"]);
  const colJam = findColumnIndexByHeader(headers, ["jam packing", "waktu packing", "jam"]);
  const colLink = findColumnIndexByHeader(headers, ["link video", "video", "link drive"]);
  const colPerangkat = findColumnIndexByHeader(headers, ["perangkat", "nama perangkat", "device"]);
  const colProduct = findColumnIndexByHeader(headers, ["product", "produk", "nama produk"]);
  const colCeklis = findColumnIndexByHeader(headers, ["ceklis produk", "ceklis", "checklist"]);

  const rows = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    const dRow = displayData[i] || r;
    const ordIdx = colOrder > 0 ? colOrder - 1 : 0;
    const resiIdx = colResi > 0 ? colResi - 1 : 1;
    const nomorOrder = String(dRow[ordIdx] || r[ordIdx] || "").trim();
    const nomorResi = String(dRow[resiIdx] || r[resiIdx] || "").trim();
    if (!nomorOrder && !nomorResi) continue;

    let linkUrl = "";
    if (colLink > 0) {
      const richCell = richValues[i][colLink - 1];
      if (richCell && richCell.getLinkUrl()) {
        linkUrl = richCell.getLinkUrl();
      } else {
        linkUrl = String(r[colLink - 1] || "").trim();
      }
    }

    let tglStr = "";
    if (colTanggal > 0) {
      const rawTgl = r[colTanggal - 1];
      if (rawTgl instanceof Date) {
        tglStr = Utilities.formatDate(rawTgl, "Asia/Jakarta", "dd/MM/yyyy");
      } else {
        tglStr = String(dRow[colTanggal - 1] || rawTgl || "").trim();
      }
    }

    let jamStr = "";
    if (colJam > 0) {
      const rawJamDisplay = String(dRow[colJam - 1] || "").trim();
      const rawJamVal = r[colJam - 1];
      if (rawJamDisplay) {
        jamStr = normalizeTimeHHMMInGas(rawJamDisplay);
      } else if (rawJamVal instanceof Date) {
        jamStr = Utilities.formatDate(rawJamVal, "Asia/Jakarta", "HH:mm");
      } else {
        jamStr = normalizeTimeHHMMInGas(rawJamVal);
      }
    }

    rows.push({
      nomorOrder: nomorOrder,
      nomorResi: nomorResi,
      namaPacker: colPacker > 0 ? String(r[colPacker - 1] || "").trim() : "",
      tanggalPacking: tglStr,
      jamPacking: jamStr,
      linkVideo: linkUrl,
      perangkat: colPerangkat > 0 ? String(dRow[colPerangkat - 1] || r[colPerangkat - 1] || "").trim() : "",
      product: colProduct > 0 ? String(dRow[colProduct - 1] || r[colProduct - 1] || "").trim() : "",
      ceklisProduk: colCeklis > 0 ? String(dRow[colCeklis - 1] || r[colCeklis - 1] || "").trim() : ""
    });
  }
  return rows;
}
// [AKHIR BAGIAN YANG DIGANTI DI Google Apps Script: Penulisan & Pembacaan "Jam Packing"]

function extractDriveFolderIdInGas(rawInput) {
  var cleaned = String(rawInput || "").trim();
  if (!cleaned) return "";
  var foldersMatch = cleaned.match(/\\/folders\\/([a-zA-Z0-9_-]{12,128})/i);
  if (foldersMatch && foldersMatch[1]) return foldersMatch[1].trim();
  var queryMatch = cleaned.match(/[?&]id=([a-zA-Z0-9_-]{12,128})/i);
  if (queryMatch && queryMatch[1]) return queryMatch[1].trim();
  if (cleaned.indexOf("/") === -1 && cleaned.indexOf(" ") === -1 && /^[a-zA-Z0-9_-]{12,128}$/.test(cleaned)) {
    return cleaned;
  }
  return "";
}

function safeBase64DecodeInGas(rawInput) {
  var str = String(rawInput || "").trim();
  if (!str) return [];
  var markerIdx = str.toLowerCase().indexOf(";base64,");
  if (markerIdx !== -1) {
    str = str.slice(markerIdx + 8);
  } else if (str.toLowerCase().indexOf("data:") === 0) {
    var lastComma = str.lastIndexOf(",");
    if (lastComma !== -1) str = str.slice(lastComma + 1);
  }
  str = str.replace(/\\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  var rem = str.length % 4;
  if (rem === 1) {
    throw new Error("Format video base64 rusak atau terpotong. Coba rekam ulang.");
  }
  if (rem > 0) {
    str += Array(5 - rem).join("=");
  }
  return Utilities.base64Decode(str);
}

function ensureDriveFileAccessibleInGas(fileOrId, ss) {
  try {
    var targetFile = typeof fileOrId === "string" ? DriveApp.getFileById(fileOrId) : fileOrId;
    if (!targetFile) return;
    try {
      targetFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (e1) {}
    try {
      var ownerEmail = ss && ss.getOwner ? String(ss.getOwner().getEmail() || "").trim() : "";
      var runnerEmail = "";
      try { runnerEmail = String(Session.getEffectiveUser().getEmail() || "").trim(); } catch (eRun) {}
      if (ownerEmail && ownerEmail.toLowerCase() !== runnerEmail.toLowerCase()) {
        try {
          targetFile.addEditor(ownerEmail);
        } catch (eAddEd) {
          try { targetFile.addViewer(ownerEmail); } catch (eAddVw) {}
        }
      }
    } catch (e2) {}
  } catch (e) {}
}

function getOrCreateRootFolder(optRootFolderName, optRootFolderId) {
  var dynamicId = extractDriveFolderIdInGas(optRootFolderId || "");
  if (!dynamicId && optRootFolderName && (String(optRootFolderName).indexOf("/folders/") !== -1 || String(optRootFolderName).indexOf("id=") !== -1)) {
    dynamicId = extractDriveFolderIdInGas(optRootFolderName);
  }
  var configuredId = dynamicId || extractDriveFolderIdInGas(ROOT_DRIVE_FOLDER_ID || "") || String(ROOT_DRIVE_FOLDER_ID || "").trim();
  if (configuredId) {
    try {
      var targetFolder = DriveApp.getFolderById(configuredId);
      // Pastikan folder bukan hanya Viewer-only agar tidak diam-diam gagal / tersimpan ke akun lain
      var runnerEmail = "";
      try { runnerEmail = String(Session.getEffectiveUser().getEmail() || "").trim(); } catch (eRun) {}
      if (runnerEmail) {
        var perm = null;
        try { perm = targetFolder.getAccess(runnerEmail); } catch (ePerm) {}
        if (perm && perm !== DriveApp.Permission.OWNER && perm !== DriveApp.Permission.EDIT) {
          throw new Error(
            "Akun Apps Script (" + runnerEmail + ") belum punya izin Editor pada folder Drive " + configuredId + ". " +
            "Buka folder Drive di livougallery@gmail.com lalu ubah aksesnya menjadi Editor atau deploy ulang Apps Script langsung dari akun livougallery@gmail.com."
          );
        }
      }
      return targetFolder;
    } catch (e) {
      if (e && String(e.message || "").indexOf("izin Editor") !== -1) {
        throw e;
      }
      // Jika folder ID tujuan sudah diatur secara eksplisit namun tidak bisa diakses oleh akun script
      var activeEmail = "";
      try { activeEmail = String(Session.getEffectiveUser().getEmail() || "").trim(); } catch (eRun2) {}
      throw new Error(
        "Folder Google Drive tujuan (" + configuredId + ") tidak dapat diakses oleh akun Apps Script" +
        (activeEmail ? " (" + activeEmail + ")" : "") +
        ". Pastikan Apps Script di-deploy dari akun livougallery@gmail.com atau beri izin Editor ke akun tersebut."
      );
    }
  }
  const cleanCustom = sanitizeFolderName(optRootFolderName || "");
  const targetName = (optRootFolderName && String(optRootFolderName).trim() !== "" && cleanCustom)
    ? cleanCustom
    : DEFAULT_ROOT_FOLDER_NAME;
  const folders = DriveApp.getFoldersByName(targetName);
  if (folders.hasNext()) {
    return folders.next();
  }
  return DriveApp.createFolder(targetName);
}

function getOrCreateSubFolder(parentFolder, subFolderName) {
  const folders = parentFolder.getFoldersByName(subFolderName);
  if (folders.hasNext()) {
    return folders.next();
  }
  return parentFolder.createFolder(subFolderName);
}

function sanitizeFolderName(name) {
  return String(name || "Packer").replace(/[\\\\/:*?"<>|]/g, "_").trim() || "Packer";
}

function sanitizeOrderCodeForFileInGas(rawCode, fallback) {
  var firstToken = String(rawCode || "").split(",").map(function(s) { return s.trim(); }).filter(function(s) { return Boolean(s) && s !== "-"; })[0] || "";
  var stripped = firstToken.replace(/^#+/, "").trim();
  var clean = stripped.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
  return clean || fallback || "TANPA-ORDER";
}

function sanitizePicForFileInGas(picName, fallback) {
  var clean = String(picName || "").trim().replace(/\\s+/g, "_").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  return clean || fallback || "Packer";
}

function buildDriveOrderFolderNameInGas(nomorOrder, fallbackCode) {
  var cleanOrder = sanitizeOrderCodeForFileInGas(nomorOrder, "");
  var cleanFallback = sanitizeOrderCodeForFileInGas(fallbackCode, "");
  var resolved = cleanOrder || cleanFallback || "TANPA-ORDER";
  return "#" + resolved;
}

function sanitizeOrderFolderNameInGas(rawFolderName, nomorOrder, fallbackCode) {
  var cleanRaw = String(rawFolderName || "").trim();
  // Hapus awalan lama "No. Order " agar nama folder selalu seragam "#<NomorOrder>"
  cleanRaw = cleanRaw.replace(/^no\\.?\\s*order\\s+/i, "").trim();
  if (cleanRaw && cleanRaw !== "#" && cleanRaw !== "#TANPA-ORDER" && cleanRaw !== "TANPA-ORDER") {
    var codeOnly = sanitizeOrderCodeForFileInGas(cleanRaw, "");
    if (codeOnly && codeOnly !== "TANPA-ORDER") {
      return "#" + codeOnly;
    }
  }
  return buildDriveOrderFolderNameInGas(nomorOrder, fallbackCode);
}

function normalizeDateFolderDDMMYYYYInGas(rawDateFolder) {
  var clean = String(rawDateFolder || "").trim();
  if (/^\\d{2}\\/\\d{2}\\/\\d{4}$/.test(clean)) return clean;
  var dash = clean.match(/^(\\d{2})-(\\d{2})-(\\d{4})$/);
  if (dash) return dash[1] + "/" + dash[2] + "/" + dash[3];
  var iso = clean.match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
  if (iso) return iso[3] + "/" + iso[2] + "/" + iso[1];
  return Utilities.formatDate(new Date(), "Asia/Jakarta", "dd/MM/yyyy");
}

function lookupOrderAndPackingDateInGas(ss, nomorOrder, nomorResi) {
  var result = {
    nomorOrder: String(nomorOrder || "").trim(),
    nomorResi: String(nomorResi || "").trim(),
    tanggalPacking: ""
  };
  if (result.nomorOrder === "-") result.nomorOrder = "";
  if (result.nomorResi === "-") result.nomorResi = "";
  var targetOrderLower = result.nomorOrder.replace(/^#+/, "").toLowerCase();
  var targetResiLower = result.nomorResi.replace(/^#+/, "").toLowerCase();
  if (!targetOrderLower && !targetResiLower) return result;

  var sheetPacking = ss.getSheetByName(TAB_DATA_PACKING);
  if (sheetPacking && sheetPacking.getLastRow() > 1) {
    var lastCol = Math.max(4, sheetPacking.getLastColumn());
    var headers = sheetPacking.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
    var colOrder = findColumnIndexByHeader(headers, ["nomor order", "no order", "order"]) || 1;
    var colResi = findColumnIndexByHeader(headers, ["nomor resi", "no resi", "resi"]) || 2;
    var colTanggal = findColumnIndexByHeader(headers, ["tanggal packing", "tgl packing", "tanggal"]) || 4;
    var rows = sheetPacking.getRange(2, 1, sheetPacking.getLastRow() - 1, lastCol).getDisplayValues();
    for (var i = rows.length - 1; i >= 0; i--) {
      var rOrd = String(rows[i][colOrder - 1] || "").trim();
      var rResi = String(rows[i][colResi - 1] || "").trim();
      var rTgl = String(rows[i][colTanggal - 1] || "").trim();
      var ordMatch = targetOrderLower && rOrd && rOrd.replace(/^#+/, "").toLowerCase() === targetOrderLower;
      var resiTokens = rResi ? rResi.split(",").map(function(s) { return s.trim().replace(/^#+/, "").toLowerCase(); }) : [];
      var resiMatch = targetResiLower && resiTokens.indexOf(targetResiLower) !== -1;
      if (ordMatch || resiMatch) {
        if (!result.nomorOrder && rOrd && rOrd !== "-") result.nomorOrder = rOrd;
        if (!result.nomorResi && rResi && rResi !== "-") result.nomorResi = rResi;
        if (rTgl && rTgl !== "-") result.tanggalPacking = rTgl;
        return result;
      }
    }
  }
  return result;
}

function findMatchingOrderFolderInDateFolderInGas(dateFolder, candidateNames) {
  for (var c = 0; c < candidateNames.length; c++) {
    var name = candidateNames[c];
    if (!name) continue;
    var iter = dateFolder.getFoldersByName(name);
    if (iter.hasNext()) {
      return iter.next();
    }
  }
  return null;
}

function resolveUnifiedOrderFolderInGas(rootFolder, preferredDateRaw, nomorOrder, nomorResi, explicitOrderFolderName, categoryNameRaw) {
  var categoryFolderName = String(categoryNameRaw || "").trim() === "Retur" ? "Retur" : "Proses Kirim";
  var primaryOrderFolderName = sanitizeOrderFolderNameInGas(explicitOrderFolderName, nomorOrder, nomorResi);
  var candidateNames = [primaryOrderFolderName];
  var cleanOrdName = nomorOrder ? buildDriveOrderFolderNameInGas(nomorOrder, "") : "";
  var cleanResiName = nomorResi ? buildDriveOrderFolderNameInGas(nomorResi, "") : "";
  if (cleanOrdName && candidateNames.indexOf(cleanOrdName) === -1) {
    candidateNames.push(cleanOrdName);
  }
  if (cleanResiName && candidateNames.indexOf(cleanResiName) === -1) {
    candidateNames.push(cleanResiName);
  }
  // Kompatibilitas mundur: jika sebelumnya sempat ada folder "No. Order #<kode>", tetap temukan dan gabungkan
  if (primaryOrderFolderName && primaryOrderFolderName !== "#TANPA-ORDER") {
    candidateNames.push("No. Order " + primaryOrderFolderName);
  }

  var preferredSlash = normalizeDateFolderDDMMYYYYInGas(preferredDateRaw || "");
  var preferredDash = preferredSlash.replace(/\\//g, "-");
  var checkedDateIds = {};

  function findInCategorySubfolder(df) {
    var catIter = df.getFoldersByName(categoryFolderName);
    if (!catIter.hasNext()) return null;
    var catFolder = catIter.next();
    var matchedOrder = findMatchingOrderFolderInDateFolderInGas(catFolder, candidateNames);
    if (!matchedOrder) return null;
    return {
      dateFolder: df,
      categoryFolder: catFolder,
      orderFolder: matchedOrder,
      dateFolderName: df.getName(),
      categoryFolderName: catFolder.getName(),
      orderFolderName: matchedOrder.getName()
    };
  }

  // 1. Cek cepat pada folder tanggal tujuan -> folder kategori (Proses Kirim / Retur)
  var preferredDateVariants = [preferredSlash, preferredDash];
  for (var pv = 0; pv < preferredDateVariants.length; pv++) {
    var dIter = rootFolder.getFoldersByName(preferredDateVariants[pv]);
    while (dIter.hasNext()) {
      var df = dIter.next();
      checkedDateIds[df.getId()] = true;
      var foundInPref = findInCategorySubfolder(df);
      if (foundInPref) {
        return foundInPref;
      }
    }
  }

  // 2. Cari di seluruh folder tanggal yang sudah ada pada kategori yang sama
  //    agar Pickup (Proses Kirim) masuk ke folder #<NoOrder> Packing, dan tambahan Retur masuk ke folder #<NoOrder> Retur
  if (primaryOrderFolderName !== "#TANPA-ORDER") {
    var allChildFolders = rootFolder.getFolders();
    while (allChildFolders.hasNext()) {
      var childFolder = allChildFolders.next();
      var childId = childFolder.getId();
      if (checkedDateIds[childId]) continue;
      var childName = String(childFolder.getName() || "").trim();
      if (!/^\\d{2}[\\/\\-]\\d{2}[\\/\\-]\\d{4}$/.test(childName) && !/^\\d{4}-\\d{2}-\\d{2}$/.test(childName)) {
        continue;
      }
      var foundInOtherDate = findInCategorySubfolder(childFolder);
      if (foundInOtherDate) {
        return foundInOtherDate;
      }
    }
  }

  // 3. Belum ada folder order pada kategori ini -> buat /<Tanggal>/<Proses Kirim | Retur>/#<NoOrder>/
  var targetDateFolder = null;
  var existingSlash = rootFolder.getFoldersByName(preferredSlash);
  if (existingSlash.hasNext()) {
    targetDateFolder = existingSlash.next();
  } else {
    var existingDash = rootFolder.getFoldersByName(preferredDash);
    if (existingDash.hasNext()) {
      targetDateFolder = existingDash.next();
    } else {
      targetDateFolder = rootFolder.createFolder(preferredSlash);
    }
  }
  var targetCategoryFolder = getOrCreateSubFolder(targetDateFolder, categoryFolderName);
  var createdOrderFolder = getOrCreateSubFolder(targetCategoryFolder, primaryOrderFolderName);
  return {
    dateFolder: targetDateFolder,
    categoryFolder: targetCategoryFolder,
    orderFolder: createdOrderFolder,
    dateFolderName: targetDateFolder.getName(),
    categoryFolderName: targetCategoryFolder.getName(),
    orderFolderName: createdOrderFolder.getName()
  };
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
`;

export function downloadTemplateCsv(
  type:
    | 'data_order'
    | 'data_pickup'
    | 'data_retur'
    | 'daftar_packer'
    | 'log_login'
    | 'log_kejadian'
    | 'pola_nomor'
    | 'daftar_perangkat'
): void {
  let content = '';
  let filename = '';

  if (type === 'data_order') {
    // [AWAL BAGIAN YANG DIGANTI DI Template CSV Data Packing: 9 Kolom (dengan Product & Ceklis Produk)]
    filename = 'Template_Data_Packing_9_Kolom_PackBukti.csv';
    content = [
      'Nomor Order,Nomor Resi,Nama Packer,Tanggal Packing,Jam Packing,Link Video,Perangkat,Product,Ceklis Produk',
      '240812ABCDEF,SPXID049281726,Budi,12/08/2025,09:15,=HYPERLINK("https://drive.google.com/file/d/contoh1/view";"Lihat video"),HP-Gudang-01,Kaos Polos (Hitam) ×1,✓ Sesuai',
      '240812GHIJKL,JNAP-99283711,Siti,12/08/2025,10:42,=HYPERLINK("https://drive.google.com/file/d/contoh2/view";"Lihat video"),HP-Gudang-01,Celana Chino (Abu) ×2,✓ Sesuai',
    ].join('\n');
    // [AKHIR BAGIAN YANG DIGANTI DI Template CSV Data Packing: 9 Kolom]
  } else if (type === 'data_pickup') {
    filename = 'Template_Data_Pickup_9_Kolom_PackBukti.csv';
    content = [
      'Nomor Order,Nomor Resi,Jenis Pickup,Waktu Pickup,Tanggal Pickup,Jam Pickup,Nama Petugas,Perangkat,Link Bukti Pickup',
      '240812ABCDEF,SPXID049281726,Reguler,12/08/2025 14:15,12/08/2025,14:15,Andi,HP-Gudang-01,',
      '261126AN0XTT7G,,Instant,12/08/2025 15:00,12/08/2025,15:00,Budi,HP-Gudang-01,=HYPERLINK("https://drive.google.com/file/d/contohPickup/view";"Lihat video")',
    ].join('\n');
  } else if (type === 'data_retur') {
    filename = 'Template_Data_Retur_11_Kolom_PackBukti.csv';
    content = [
      'Nomor Order,Nomor Resi,Kondisi,Catatan,Jumlah Foto,Link Foto,Link Video,Nama Petugas,Tanggal Retur,Jam Retur,Perangkat',
      '240812ABCDEF,SPXID049281726,Barang Rusak,Kemasan penyok di sudut,3,https://drive.google.com/file/d/contohFoto1/view,=HYPERLINK("https://drive.google.com/file/d/contohReturVid/view";"Lihat video retur"),Andi,12/08/2025,16:20,HP-Gudang-01',
    ].join('\n');
  } else if (type === 'daftar_packer') {
    // [AWAL BAGIAN YANG DIGANTI DI Template CSV Daftar Packer: 8 Kolom]
    filename = 'Template_Daftar_Packer_8_Kolom_PackBukti.csv';
    content = [
      'Nama Packer,PIN,Peran,Status,Tanggal Ditambahkan,Gagal Berturut,Terkunci Sampai,Foto Profil',
      'Andi,112233,Admin,Aktif,01/08/2025 08:00,0,,',
      'Budi,012345,Packer,Aktif,01/08/2025 08:00,0,,',
      'Dewi,223344,Admin,Aktif,03/08/2025 09:00,0,,',
      'Rizky,334455,Packer,Aktif,05/08/2025 10:00,0,,',
      'Siti,445566,Packer,Aktif,01/08/2025 08:00,0,,',
    ].join('\n');
    // [AKHIR BAGIAN YANG DIGANTI DI Template CSV Daftar Packer: 8 Kolom]
  } else if (type === 'log_login') {
    filename = 'Template_Log_Login_5_Kolom_PackBukti.csv';
    content = [
      'Tanggal,Jam,Nama Packer,Peran,Hasil',
      '17/11/2026,08:01,Andi,Admin,Berhasil',
      '17/11/2026,08:04,Budi,Packer,PIN salah',
      '17/11/2026,08:05,Budi,Packer,Terkunci',
    ].join('\n');
  } else if (type === 'log_kejadian') {
    filename = 'Template_Log_Kejadian_PackBukti.csv';
    content = [
      'Waktu,Nama Packer,Jenis,Nomor Order,Nomor Resi,Keterangan',
      '17/11/2026 09:30,Budi,Batal rekaman,240812MNOPQR,JT8827162514,Durasi saat dibatalkan: 00:15',
      '17/11/2026 11:00,Andi,Ubah peran,-,-,Peran Budi diubah dari Packer menjadi Admin',
    ].join('\n');
  } else if (type === 'pola_nomor') {
    filename = 'Template_Pola_Nomor_6_Kolom_PackBukti.csv';
    content = [
      'Jenis,Nama Pola,Awalan,Panjang,Format,Aktif',
      'Order,Order Shopee (Instant/Sameday & Pesanan Shopee),,12-16,^\\d{6}(?=.*[A-Za-z])[A-Za-z0-9]{6,10}$,Ya',
      'Order,TikTok Shop Order ID,5,18,^5\\d{17}$,Ya',
      'Resi,Resi Shopee Xpress (SPX + Kode Negara),SPX,10-22,^SPX[A-Za-z]{2}\\d+[A-Za-z]?$,Ya',
      'Resi,"Resi J&T / Shopee / TikTok (JP, JT, JX)","JP, JT, JX",10-18,^J[PTX]\\d+[A-Za-z]?$,Ya',
      'Resi,Resi JNE (JNAP-),JNAP-,10-20,^JNAP-[A-Za-z0-9-]+$,Ya',
      'Resi,Resi SiCepat (SCP-),SCP-,10-20,^SCP-[A-Za-z0-9-]+$,Ya',
      'Resi,Resi AnterAja (ANTERAJA-),ANTERAJA-,12-22,^ANTERAJA-[A-Za-z0-9-]+$,Ya',
      'Resi,Resi Instant Grab Shopee (IN-),IN-,10-36,^IN-\\d+-[A-Za-z0-9-]+$,Ya',
      'Resi,Resi Instant Grab TikTok (SD-),SD-,10-36,^SD-\\d+-[A-Za-z0-9-]+$,Ya',
      'Resi,Resi Sameday Blitz-ID (BEMAWB),BEMAWB,10-36,^BEMAWB-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$,Ya',
      'Resi,Resi Sameday Anteraja Sameday (TSA),TSA,10-36,^TSA-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$,Ya',
      'Resi,Resi Instant Shopee (34...),34,13-22,^34\\d{11,20}$,Ya',
      'Resi,Resi Instant Gojek (GK),GK,10-32,^GK-?[A-Za-z0-9-]*\\d[A-Za-z0-9-]*$,Ya',
      'Resi,Resi Diawali Huruf Lain (Reguler),,8-35,^[A-Za-z][A-Za-z0-9-]*\\d[A-Za-z0-9-]*$,Ya',
    ].join('\n');
  } else if (type === 'daftar_perangkat') {
    filename = 'Template_Daftar_Perangkat_3_Kolom_PackBukti.csv';
    content = [
      'Nama Perangkat,Aktif,Tanggal Ditambahkan',
      'HP-Gudang-01,Ya,01/08/2025',
    ].join('\n');
  }

  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
// ============================================================================
// [AKHIR BAGIAN YANG DIGANTI DI src/utils/gasTemplate.ts]
// ============================================================================
