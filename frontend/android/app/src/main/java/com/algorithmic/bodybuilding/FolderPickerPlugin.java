package com.algorithmic.bodybuilding;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ConcurrentHashMap;

@CapacitorPlugin(name = "FolderPicker")
public class FolderPickerPlugin extends Plugin {
    private static final String[] CHILD_PROJECTION = new String[] {
        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE
    };

    private final Object fileLock = new Object();
    private final ConcurrentHashMap<String, String> docIdCache = new ConcurrentHashMap<>();

    // ── Folder Picker ──────────────────────────────────────────────────────────

    @PluginMethod
    public void pickDirectory(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        );
        startActivityForResult(call, intent, "handlePickResult");
    }

    @ActivityCallback
    private void handlePickResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            Uri treeUri = result.getData().getData();
            if (treeUri == null) { call.reject("No URI returned"); return; }

            // Take persistent permissions so access survives app restarts
            try {
                getContext().getContentResolver().takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                );
            } catch (SecurityException e) {
                call.reject("Could not persist folder permission: " + e.getMessage());
                return;
            }

            docIdCache.clear();

            // Build a human-readable display name from the URI path segment
            // SAF tree URIs look like: content://…/tree/primary%3AMyFolder
            String displayName = treeUri.getLastPathSegment();
            if (displayName != null && displayName.contains(":")) {
                displayName = displayName.substring(displayName.lastIndexOf(":") + 1);
                if (displayName.trim().isEmpty()) {
                    displayName = "Internal Storage";
                }
            }
            if (displayName == null || displayName.trim().isEmpty()) {
                displayName = treeUri.toString();
            }

            JSObject ret = new JSObject();
            ret.put("uri", treeUri.toString());
            ret.put("displayName", displayName);
            call.resolve(ret);
        } else {
            call.reject("Folder selection cancelled");
        }
    }

    // ── Directory Listing ──────────────────────────────────────────────────────

    @PluginMethod
    public void listDirectory(PluginCall call) {
        String uriStr = call.getString("uri");
        String subpath = call.getString("subpath");
        if (uriStr == null) { call.reject("No URI provided"); return; }

        try {
            ContentResolver cr = getContext().getContentResolver();
            Uri treeUri = Uri.parse(uriStr);
            String[] parts = (subpath == null || subpath.trim().isEmpty())
                ? new String[0]
                : splitRelativePath(subpath);
            if (parts == null) { call.reject("Invalid directory"); return; }

            String dirDocId = resolveDirectoryDocId(cr, treeUri, uriStr, parts, parts.length, false);
            JSArray files = new JSArray();
            JSArray directories = new JSArray();
            if (dirDocId != null) {
                String baseRel = joinParts(parts, parts.length);
                Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, dirDocId);
                try (Cursor cursor = cr.query(childrenUri, CHILD_PROJECTION, null, null, null)) {
                    if (cursor != null) {
                        while (cursor.moveToNext()) {
                            String childDocId = cursor.getString(0);
                            String name = cursor.getString(1);
                            String mime = cursor.getString(2);
                            if (name == null || name.startsWith(".")) continue;
                            if (childDocId != null) {
                                String childRel = baseRel.isEmpty() ? name : baseRel + "/" + name;
                                docIdCache.put(cacheKey(uriStr, childRel), childDocId);
                            }
                            if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                                directories.put(name);
                            } else {
                                files.put(name);
                            }
                        }
                    }
                } catch (Exception staleErr) {
                    evictUriCache(uriStr);
                    throw staleErr;
                }
            }
            JSObject ret = new JSObject();
            ret.put("files", files);
            ret.put("directories", directories);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("listDirectory failed: " + e.getMessage());
        }
    }

    // ── Read File ──────────────────────────────────────────────────────────────

    @PluginMethod
    public void readFile(PluginCall call) {
        String uriStr   = call.getString("uri");
        String filename = call.getString("filename");
        if (uriStr == null || filename == null) { call.reject("Missing parameters"); return; }

        try {
            ContentResolver cr = getContext().getContentResolver();
            Uri treeUri = Uri.parse(uriStr);
            String[] parts = splitRelativePath(filename);
            if (parts == null) { call.reject("Invalid path: " + filename); return; }
            String normRel = joinParts(parts, parts.length);
            String fileCacheKey = cacheKey(uriStr, normRel);

            String cachedDocId = docIdCache.get(fileCacheKey);
            if (cachedDocId != null) {
                try {
                    Uri fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, cachedDocId);
                    byte[] bytes;
                    try (InputStream is = cr.openInputStream(fileUri)) {
                        if (is == null) { throw new IOException("Could not open file"); }
                        bytes = readStream(is);
                    }
                    JSObject ret = new JSObject();
                    ret.put("data", new String(bytes, StandardCharsets.UTF_8));
                    call.resolve(ret);
                    return;
                } catch (Exception ignored) {
                    evictUriCache(uriStr);
                }
            }

            String parentDocId = resolveDirectoryDocId(cr, treeUri, uriStr, parts, parts.length - 1, false);
            if (parentDocId == null) { call.reject("Directory not found for: " + filename); return; }

            String leafName = parts[parts.length - 1];
            String fileDocId = findChildDocId(cr, treeUri, uriStr, joinParts(parts, parts.length - 1), parentDocId, leafName, false);
            if (fileDocId == null) { call.reject("File not found: " + filename); return; }

            Uri fileUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, fileDocId);
            byte[] bytes;
            try (InputStream is = cr.openInputStream(fileUri)) {
                if (is == null) { call.reject("Could not open file"); return; }
                bytes = readStream(is);
            }

            JSObject ret = new JSObject();
            ret.put("data", new String(bytes, StandardCharsets.UTF_8));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("readFile failed: " + e.getMessage());
        }
    }

    // ── Write File ─────────────────────────────────────────────────────────────

    @PluginMethod
    public void writeFile(PluginCall call) {
        String uriStr   = call.getString("uri");
        String filename = call.getString("filename");
        String data     = call.getString("data");
        if (uriStr == null || filename == null || data == null) { call.reject("Missing parameters"); return; }

        try {
            ContentResolver cr = getContext().getContentResolver();
            Uri treeUri = Uri.parse(uriStr);
            String[] parts = splitRelativePath(filename);
            if (parts == null) { call.reject("Invalid path: " + filename); return; }
            String normRel = joinParts(parts, parts.length);
            String fileCacheKey = cacheKey(uriStr, normRel);
            byte[] payload = data.getBytes(StandardCharsets.UTF_8);

            // Fast path: cached document ID avoids directory traversal and lock contention on lookup
            String cachedDocId = docIdCache.get(fileCacheKey);
            if (cachedDocId != null) {
                Uri cachedUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, cachedDocId);
                synchronized (fileLock) {
                    try (OutputStream os = cr.openOutputStream(cachedUri, "wt")) {
                        if (os == null) { throw new IOException("Could not open output stream"); }
                        os.write(payload);
                        os.flush();
                        JSObject ret = new JSObject();
                        ret.put("success", true);
                        call.resolve(ret);
                        return;
                    } catch (Exception ignored) {
                        evictUriCache(uriStr);
                    }
                }
            }

            String parentDocId = resolveDirectoryDocId(cr, treeUri, uriStr, parts, parts.length - 1, false);
            synchronized (fileLock) {
                if (parentDocId == null) {
                    parentDocId = resolveDirectoryDocId(cr, treeUri, uriStr, parts, parts.length - 1, true);
                }
                if (parentDocId == null) { call.reject("Failed to resolve directory for: " + filename); return; }

                String parentRel = joinParts(parts, parts.length - 1);
                String leafName = parts[parts.length - 1];
                String fileDocId = findChildDocId(cr, treeUri, uriStr, parentRel, parentDocId, leafName, false);
                Uri fileUri = fileDocId != null
                    ? DocumentsContract.buildDocumentUriUsingTree(treeUri, fileDocId)
                    : null;

                if (fileUri == null) {
                    String mimeType = leafName.contains(".") ? "application/octet-stream" : "text/plain";
                    Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);
                    Uri createdUri = DocumentsContract.createDocument(cr, parentUri, mimeType, leafName);
                    if (createdUri != null) {
                        String createdName = queryDisplayName(cr, createdUri);
                        if (createdName != null && !leafName.equals(createdName)) {
                            Uri renamed = DocumentsContract.renameDocument(cr, createdUri, leafName);
                            if (renamed != null) {
                                createdUri = renamed;
                            } else {
                                String existingDocId = findChildDocId(cr, treeUri, uriStr, parentRel, parentDocId, leafName, false);
                                if (existingDocId != null) {
                                    DocumentsContract.deleteDocument(cr, createdUri);
                                    createdUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, existingDocId);
                                }
                            }
                        }
                        fileUri = createdUri;
                        String createdDocId = DocumentsContract.getDocumentId(fileUri);
                        if (createdDocId != null) {
                            docIdCache.put(fileCacheKey, createdDocId);
                        }
                    }
                }
                if (fileUri == null) { call.reject("Failed to create file: " + filename); return; }

                // "wt" = write + truncate, so we always overwrite cleanly
                try (OutputStream os = cr.openOutputStream(fileUri, "wt")) {
                    if (os == null) { call.reject("Could not open output stream"); return; }
                    os.write(payload);
                    os.flush();
                }

                JSObject ret = new JSObject();
                ret.put("success", true);
                call.resolve(ret);
            }
        } catch (Exception e) {
            call.reject("writeFile failed: " + e.getMessage());
        }
    }

    // ── Helpers ────────────────────────────────────────────────────────────────

    private String cacheKey(String uriStr, String relPath) {
        return uriStr + "|" + relPath;
    }

    private void evictUriCache(String uriStr) {
        String prefix = uriStr + "|";
        docIdCache.entrySet().removeIf(entry -> entry.getKey().startsWith(prefix));
    }

    private String joinParts(String[] parts, int count) {
        if (count <= 0) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < count; i++) {
            if (i > 0) sb.append('/');
            sb.append(parts[i]);
        }
        return sb.toString();
    }

    private String[] splitRelativePath(String path) {
        if (path == null) return null;
        String[] raw = path.replace('\\', '/').split("/");
        java.util.List<String> clean = new java.util.ArrayList<>();
        for (String seg : raw) {
            if (seg.isEmpty()) continue;
            if (".".equals(seg) || "..".equals(seg)) return null;
            clean.add(seg);
        }
        return clean.isEmpty() ? null : clean.toArray(new String[0]);
    }

    private String resolveDirectoryDocId(
        ContentResolver cr,
        Uri treeUri,
        String uriStr,
        String[] parts,
        int count,
        boolean createMissing
    ) throws Exception {
        String rootDocId = DocumentsContract.getTreeDocumentId(treeUri);
        String currentDocId = rootDocId;
        String currentRel = "";

        for (int i = 0; i < count; i++) {
            String seg = parts[i];
            String nextRel = currentRel.isEmpty() ? seg : currentRel + "/" + seg;
            String key = cacheKey(uriStr, nextRel);
            String nextDocId = docIdCache.get(key);
            if (nextDocId == null) {
                nextDocId = findChildDocId(cr, treeUri, uriStr, currentRel, currentDocId, seg, true);
                if (nextDocId == null) {
                    if (!createMissing) return null;
                    Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, currentDocId);
                    Uri createdDirUri = DocumentsContract.createDocument(
                        cr, parentUri, DocumentsContract.Document.MIME_TYPE_DIR, seg
                    );
                    if (createdDirUri == null) return null;
                    nextDocId = DocumentsContract.getDocumentId(createdDirUri);
                    if (nextDocId != null) {
                        docIdCache.put(key, nextDocId);
                    }
                }
            }
            if (nextDocId == null) return null;
            currentDocId = nextDocId;
            currentRel = nextRel;
        }
        return currentDocId;
    }

    private String findChildDocId(
        ContentResolver cr,
        Uri treeUri,
        String uriStr,
        String parentRel,
        String parentDocId,
        String targetName,
        boolean mustBeDir
    ) {
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String matchedId = null;
        try (Cursor cursor = cr.query(childrenUri, CHILD_PROJECTION, null, null, null)) {
            if (cursor == null) return null;
            while (cursor.moveToNext()) {
                String childDocId = cursor.getString(0);
                String name = cursor.getString(1);
                String mime = cursor.getString(2);
                if (name == null || childDocId == null) continue;
                if (!name.startsWith(".")) {
                    String childRel = parentRel.isEmpty() ? name : parentRel + "/" + name;
                    docIdCache.put(cacheKey(uriStr, childRel), childDocId);
                }
                if (matchedId == null && targetName.equals(name)) {
                    boolean isDir = DocumentsContract.Document.MIME_TYPE_DIR.equals(mime);
                    if (!mustBeDir || isDir) {
                        matchedId = childDocId;
                    }
                }
            }
        }
        return matchedId;
    }

    private String queryDisplayName(ContentResolver cr, Uri docUri) {
        try (Cursor cursor = cr.query(
            docUri,
            new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME },
            null,
            null,
            null
        )) {
            if (cursor != null && cursor.moveToFirst()) {
                return cursor.getString(0);
            }
        }
        return null;
    }

    private byte[] readStream(InputStream is) throws IOException {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) != -1) baos.write(buf, 0, n);
        return baos.toByteArray();
    }
}
