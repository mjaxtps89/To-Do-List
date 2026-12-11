import { Capacitor, registerPlugin } from '@capacitor/core'

const ClockAlarm = registerPlugin('ClockAlarm')

export function isAndroidNativeApp() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
}

export function scheduleNativeAlarm({ taskId, date, time, message }) {
  return ClockAlarm.scheduleAlarm({ taskId, date, time, message })
}

export function cancelNativeAlarm({ taskId }) {
  return ClockAlarm.cancelAlarm({ taskId })
}
