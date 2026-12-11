package com.stella.daylist;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

final class LocalAlarmScheduler {

    private static final String TAG = "DaylistAlarm";
    private static final String PREFS = "scheduled_task_alarms";
    private static final String KEY_PREFIX = "task.";
    private static final String ACTION_FIRE = "com.stella.daylist.FIRE_TASK_ALARM";

    private LocalAlarmScheduler() {}

    static long schedule(Context context, String taskId, String date, String time, String message) {
        if (taskId == null || taskId.trim().isEmpty()) {
            throw new IllegalArgumentException("Alarm task ID cannot be empty.");
        }
        if (message == null || message.trim().isEmpty()) {
            throw new IllegalArgumentException("Alarm label cannot be empty.");
        }

        final long triggerAt;
        try {
            LocalDate localDate = LocalDate.parse(date, DateTimeFormatter.ISO_LOCAL_DATE);
            LocalTime localTime = LocalTime.parse(time, DateTimeFormatter.ofPattern("HH:mm"));
            triggerAt = localDate.atTime(localTime).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        } catch (DateTimeParseException | NullPointerException error) {
            throw new IllegalArgumentException("Enter a valid alarm date and time.", error);
        }
        if (triggerAt <= System.currentTimeMillis()) {
            throw new IllegalArgumentException("Choose a future date and time for the alarm.");
        }

        setAlarm(context, taskId, date, time, message, triggerAt);
        JSONObject record = new JSONObject();
        try {
            record.put("date", date);
            record.put("time", time);
            record.put("message", message.trim());
        } catch (JSONException error) {
            throw new IllegalStateException("Could not save the alarm for device restart.", error);
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PREFIX + taskId, record.toString())
            .apply();
        return triggerAt;
    }

    static void cancel(Context context, String taskId) {
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarmManager != null) {
            PendingIntent pendingIntent = alarmPendingIntent(context, taskId);
            alarmManager.cancel(pendingIntent);
            pendingIntent.cancel();
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_PREFIX + taskId)
            .apply();
    }

    static void restore(Context context) {
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            && (alarmManager == null || !alarmManager.canScheduleExactAlarms())) {
            Log.e(TAG, "Exact-alarm access is unavailable; saved alarms were not restored.");
            return;
        }

        Map<String, ?> records = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getAll();
        ArrayList<Map.Entry<String, ?>> pending = new ArrayList<>(records.entrySet());
        for (Map.Entry<String, ?> entry : pending) {
            if (!entry.getKey().startsWith(KEY_PREFIX) || !(entry.getValue() instanceof String)) continue;
            String taskId = entry.getKey().substring(KEY_PREFIX.length());
            try {
                JSONObject record = new JSONObject((String) entry.getValue());
                schedule(context, taskId, record.getString("date"), record.getString("time"), record.getString("message"));
            } catch (SecurityException error) {
                Log.e(TAG, "Exact-alarm access was revoked for task " + taskId, error);
            } catch (Exception error) {
                Log.e(TAG, "Could not restore alarm for task " + taskId, error);
                cancel(context, taskId);
            }
        }
    }

    static void consume(Context context, String taskId) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_PREFIX + taskId)
            .apply();
    }

    static Uri alarmUri(String taskId) {
        return Uri.parse("daylist://task-alarm/" + Uri.encode(taskId));
    }

    private static void setAlarm(Context context, String taskId, String date, String time, String message, long triggerAt) {
        AlarmManager alarmManager = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarmManager == null) throw new IllegalStateException("Android alarm service is unavailable.");

        Intent showIntent = new Intent(context, MainActivity.class)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .setData(alarmUri(taskId));
        PendingIntent showPendingIntent = PendingIntent.getActivity(
            context,
            taskId.hashCode(),
            showIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        AlarmManager.AlarmClockInfo alarmClockInfo = new AlarmManager.AlarmClockInfo(triggerAt, showPendingIntent);
        alarmManager.setAlarmClock(alarmClockInfo, alarmPendingIntent(context, taskId, date, time, message));
    }

    private static PendingIntent alarmPendingIntent(Context context, String taskId) {
        Intent intent = new Intent(context, AlarmReceiver.class)
            .setAction(ACTION_FIRE)
            .setData(alarmUri(taskId));
        return PendingIntent.getBroadcast(
            context,
            taskId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private static PendingIntent alarmPendingIntent(Context context, String taskId, String date, String time, String message) {
        Intent intent = new Intent(context, AlarmReceiver.class)
            .setAction(ACTION_FIRE)
            .setData(alarmUri(taskId))
            .putExtra("taskId", taskId)
            .putExtra("date", date)
            .putExtra("time", time)
            .putExtra("message", message);
        return PendingIntent.getBroadcast(
            context,
            taskId.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }
}
