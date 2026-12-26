package io.github.patschgoo.audiovoice;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;

/**
 * What the page cannot do by itself: keep the screen on, hide the system bars, share, and write one video at a
 * time into Movies/AudioVoice, piece by piece, so its size is not limited by memory.
 */
@CapacitorPlugin(name = "Phone")
public class PhonePlugin extends Plugin {

    private static final String FOLDER = Environment.DIRECTORY_MOVIES + "/AudioVoice";

    private volatile boolean fullScreen;
    private Uri uri;
    private ParcelFileDescriptor descriptor;
    private FileChannel channel;

    @PluginMethod
    public void create(PluginCall call) {
        try {
            discardOpen();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Video.Media.DISPLAY_NAME, call.getString("name", "video.mp4"));
            values.put(MediaStore.Video.Media.MIME_TYPE, call.getString("type", "video/mp4"));
            values.put(MediaStore.Video.Media.RELATIVE_PATH, FOLDER);
            values.put(MediaStore.Video.Media.IS_PENDING, 1);
            uri = resolver().insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values);
            if (uri == null) throw new IOException("The gallery refused a new video");
            descriptor = resolver().openFileDescriptor(uri, "rw");
            if (descriptor == null) throw new IOException("The new video could not be opened");
            channel = new FileOutputStream(descriptor.getFileDescriptor()).getChannel();

            JSObject result = new JSObject();
            result.put("uri", uri.toString());
            result.put("name", displayName(call.getString("name", "video.mp4")));
            result.put("folder", FOLDER);
            call.resolve(result);
        } catch (Exception e) {
            discardOpen();
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        try {
            if (channel == null) throw new IOException("No video is open");
            // JavaScript numbers may arrive as Integer, Long or Double.
            long position = ((Number) call.getData().get("position")).longValue();
            ByteBuffer data = ByteBuffer.wrap(Base64.decode(call.getString("data", ""), Base64.NO_WRAP));
            while (data.hasRemaining()) position += channel.write(data, position);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void finish(PluginCall call) {
        try {
            if (channel == null) throw new IOException("No video is open");
            closeOpen();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Video.Media.IS_PENDING, 0);
            resolver().update(uri, values, null, null);
            uri = null;
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void discard(PluginCall call) {
        discardOpen();
        call.resolve();
    }

    @PluginMethod
    public void share(PluginCall call) {
        try {
            Intent send = new Intent(Intent.ACTION_SEND)
                .setType(call.getString("type", "video/mp4"))
                .putExtra(Intent.EXTRA_STREAM, Uri.parse(call.getString("uri")))
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(send, null));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), e);
        }
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    @PluginMethod
    public void fullScreen(PluginCall call) {
        fullScreen = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
            bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            if (fullScreen) bars.hide(WindowInsetsCompat.Type.systemBars());
            else bars.show(WindowInsetsCompat.Type.systemBars());
            call.resolve();
        });
    }

    /** Back first leaves full screen. Returns false when there is nothing to leave. */
    boolean leaveFullScreen() {
        if (!fullScreen) return false;
        getBridge().triggerWindowJSEvent("leavefullscreen");
        return true;
    }

    /** Android silences the microphone in the background, so the page ends a running recording here. */
    @Override
    protected void handleOnStop() {
        getBridge().triggerWindowJSEvent("appleft");
    }

    @Override
    protected void handleOnDestroy() {
        discardOpen();
    }

    private ContentResolver resolver() {
        return getContext().getContentResolver();
    }

    /** Android adds a number when the name is taken. */
    private String displayName(String fallback) {
        try (Cursor c = resolver().query(uri, new String[] { MediaStore.Video.Media.DISPLAY_NAME }, null, null, null)) {
            return c != null && c.moveToFirst() ? c.getString(0) : fallback;
        }
    }

    private void closeOpen() throws IOException {
        if (channel != null) channel.close();
        if (descriptor != null) descriptor.close();
        channel = null;
        descriptor = null;
    }

    private void discardOpen() {
        try {
            closeOpen();
        } catch (IOException ignored) {
            // The file is deleted next.
        }
        if (uri != null) resolver().delete(uri, null, null);
        uri = null;
    }
}
