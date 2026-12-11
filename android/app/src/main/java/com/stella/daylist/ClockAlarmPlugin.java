package com.stella.daylist;

import android.Manifest;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "ClockAlarm",
    permissions = {
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications")
    }
)
public class ClockAlarmPlugin extends Plugin {

    @PluginMethod
    public void scheduleAlarm(PluginCall call) {
        String taskId = call.getString("taskId");
        String date = call.getString("date");
        String time = call.getString("time");
        String message = call.getString("message");

        if (taskId == null || taskId.trim().isEmpty()) {
            call.reject("Alarm task ID cannot be empty.");
            return;
        }
        if (message == null || message.trim().isEmpty()) {
            call.reject("Alarm label cannot be empty.");
            return;
        }
        if (date == null || time == null) {
            call.reject("Alarm date and time are required.");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("notifications", call, "onNotificationsPermissionResult");
            return;
        }

        continueScheduling(call);
    }

    @PluginMethod
    public void cancelAlarm(PluginCall call) {
        String taskId = call.getString("taskId");
        if (taskId == null || taskId.trim().isEmpty()) {
            call.reject("Alarm task ID cannot be empty.");
            return;
        }

        LocalAlarmScheduler.cancel(getContext(), taskId);
        JSObject result = new JSObject();
        result.put("cancelled", true);
        call.resolve(result);
    }

    @PermissionCallback
    public void onNotificationsPermissionResult(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("Allow notifications in Android settings to receive task alarms.");
            return;
        }
        continueScheduling(call);
    }

    @ActivityCallback
    public void onExactAlarmSettingsResult(PluginCall call) {
        if (!canScheduleExactAlarms()) {
            call.reject("Allow exact alarms for this app in Android settings to schedule task alarms.");
            return;
        }
        schedule(call);
    }

    private void continueScheduling(PluginCall call) {
        if (!canShowNotifications()) {
            call.reject("Enable notifications for this app in Android settings to receive task alarms.");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !canScheduleExactAlarms()) {
            Intent intent = new Intent(
                Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                Uri.parse("package:" + getContext().getPackageName())
            );
            startActivityForResult(call, intent, "onExactAlarmSettingsResult");
            return;
        }

        schedule(call);
    }

    private boolean canScheduleExactAlarms() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        AlarmManager alarmManager = (AlarmManager) getContext().getSystemService(Context.ALARM_SERVICE);
        return alarmManager != null && alarmManager.canScheduleExactAlarms();
    }

    private boolean canShowNotifications() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        NotificationManager manager = getContext().getSystemService(NotificationManager.class);
        return manager != null && manager.areNotificationsEnabled();
    }

    private void schedule(PluginCall call) {
        try {
            long scheduledFor = LocalAlarmScheduler.schedule(
                getContext(),
                call.getString("taskId"),
                call.getString("date"),
                call.getString("time"),
                call.getString("message")
            );
            JSObject result = new JSObject();
            result.put("scheduledFor", scheduledFor);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "Could not schedule the Android alarm." : error.getMessage(), error);
        }
    }
}
