package com.monroe.moneyweather;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.util.Log;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;

/**
 * Launches the user's own email app with a prefilled feedback message.
 * Attachments are staged in cacheDir/feedback and shared via FileProvider.
 */
@CapacitorPlugin(name = "FeedbackEmail")
public class FeedbackEmailPlugin extends Plugin {
    private static final String TAG = "FeedbackEmail";

    @PluginMethod
    public void compose(PluginCall call) {
        String to = call.getString("to", "");
        String subject = call.getString("subject", "");
        String body = call.getString("body", "");
        JSArray attachments = call.getArray("attachments");

        try {
            Intent intent;
            if (attachments != null && attachments.length() > 0) {
                File dir = new File(getContext().getCacheDir(), "feedback");
                if (dir.exists()) {
                    File[] old = dir.listFiles();
                    if (old != null) {
                        for (File f : old) f.delete();
                    }
                }
                dir.mkdirs();

                ArrayList<Uri> uris = new ArrayList<>();
                for (int i = 0; i < attachments.length(); i++) {
                    JSONObject att = attachments.getJSONObject(i);
                    String name = sanitize(att.optString("name", "attachment"));
                    byte[] bytes = Base64.decode(att.optString("base64", ""), Base64.DEFAULT);
                    File out = new File(dir, name);
                    try (FileOutputStream fos = new FileOutputStream(out)) {
                        fos.write(bytes);
                    }
                    uris.add(FileProvider.getUriForFile(
                            getContext(),
                            getContext().getPackageName() + ".fileprovider",
                            out));
                }

                intent = new Intent(Intent.ACTION_SEND_MULTIPLE);
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_EMAIL, new String[] { to });
                intent.putExtra(Intent.EXTRA_SUBJECT, subject);
                intent.putExtra(Intent.EXTRA_TEXT, body);
                intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                // ClipData is needed for the URI read-permission grant on
                // newer Android versions.
                ClipData clip = ClipData.newRawUri("attachments", uris.get(0));
                for (int i = 1; i < uris.size(); i++) {
                    clip.addItem(new ClipData.Item(uris.get(i)));
                }
                intent.setClipData(clip);
            } else {
                intent = new Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:"));
                intent.putExtra(Intent.EXTRA_EMAIL, new String[] { to });
                intent.putExtra(Intent.EXTRA_SUBJECT, subject);
                intent.putExtra(Intent.EXTRA_TEXT, body);
            }

            Intent chooser = Intent.createChooser(intent, "Send suggestion");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getContext().startActivity(chooser);
                JSObject result = new JSObject();
                result.put("launched", true);
                call.resolve(result);
            } catch (ActivityNotFoundException e) {
                call.reject("No email app found", e);
            }
        } catch (IOException | JSONException e) {
            Log.e(TAG, "compose failed", e);
            call.reject("Failed to compose email: " + e.getMessage(), e);
        }
    }

    private static String sanitize(String name) {
        String base = new File(name).getName();
        String cleaned = base.replaceAll("[^\\w.\\- ]+", "_");
        return cleaned.isEmpty() ? "attachment" : cleaned;
    }
}
