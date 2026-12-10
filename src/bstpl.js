// Parser for BSTPL-17IS packets (protocol document v8.0.9):
//   BSTPL$<type>,<Vehicle ID>,<21 basic fields>,{<143 vehicle fields>,<L|H>}#
// Basic fields are decoded into typed values. Vehicle (CAN) fields are kept as the strings
// the device sent, keyed by name, because the document gives no scaling or byte order.

export const PACKET_TYPES = { 1: 'NORMAL', 2: 'DIGITAL_INPUT', 3: 'MAIN_POWER', 4: 'INTERNAL_BATTERY', 5: 'HARSH_ACCELERATION', 6: 'HARSH_BRAKING', 7: 'OVER_SPEEDING', 8: 'BOX_OPEN_CLOSE', 9: 'SOS' };

// Protocol fields 22–164, in order.
export const VEHICLE_FIELDS = [
  'vehicle_speed', 'battery_pack_voltage', 'battery_pack_current', 'soc_power_battery', 'total_mileage', 'gear_position',
  'left_charger_working_status', 'left_charger_failure_status', 'left_charger_connection_status',
  'right_charger_working_status', 'right_charger_failure_status', 'right_charger_connection_status',
  'water_temp_1_alarm', 'water_temp_2_alarm', 'abs_ebs_yellow_light_status', 'battery_discharge_power', 'battery_charging_power',
  'battery_temp_1', 'battery_temp_2', 'battery_temp_3', 'battery_temp_4', 'soc', 'max_cell_voltage', 'min_cell_voltage',
  'state_of_health', 'motor_temp', 'range_to_empty', 'total_energy_consumed', 'time_to_full_charge', 'charging_status', 'vin',
  'indoor_temp', 'outdoor_temp', 'btms_coolant_out_temp', 'air_pressure_1', 'air_pressure_2', 'acc_pedal_pct', 'brake_pedal_pct',
  'brake_pad_level', 'motor_temp_left', 'motor_rpm_left', 'v2g_temp_left', 'motor_temp_right', 'motor_rpm_right', 'v2g_temp_right',
  'v2g_current_left', 'v2g_current_right', 'dcdc_output_voltage', 'dcdc_input_voltage', 'dcdc_temp',
  'steering_inverter_input_voltage', 'steering_inverter_output_current', 'steering_motor_rpm',
  'air_compressor_inverter_input_voltage', 'air_compressor_inverter_output_current', 'air_compressor_motor_rpm',
  'battery_sub_pack_1_thermal_req', 'battery_sub_pack_2_thermal_req', 'battery_sub_pack_3_thermal_req', 'battery_sub_pack_4_thermal_req',
  'btm_target_water_temp', 'battery_heat_pipe_1_open_req', 'battery_heat_pipe_2_open_req', 'battery_heat_pipe_3_open_req',
  'battery_heat_pipe_4_open_req', 'btm_working_status', 'water_filling_pump_status', 'occupancy_1', 'occupancy_2',
  'level_fault_flag', 'cooling_heating_fault_code', 'liquid_level_1_alarm', 'water_circulation_fault',
  'water_temp_sensor_1', 'water_temp_sensor_2', 'water_temp_sensor_3', 'water_temp_sensor_4', 'btm_target_water_temp_2',
  'bus_undervoltage', 'busbar_overvoltage', 'hv_precharge', 'lv24_undervoltage', 'lv24_overvoltage', 'compressor_failure',
  'water_pump_failure', 'refrigeration_failure', 'defrost_sensor_failure', 'vehicle_can_comm_failure',
  'water_outlet_sensor_failure', 'water_inlet_sensor_failure', 'low_water_level_alarm', 'ptc_heater_failure', 'fan_failure',
  'relay_bonding_failure', 'ptc_can_comm_failure', 'cmp_can_comm_failure', 'anti_freeze_protection',
  'exhaust_temp_sensor_failure', 'exhaust_temp_protection', 'can_subnet_comm_failure', 'fault_marking_code',
  'high_voltage_value', 'low_voltage_value', 'charging_allowed', 'discharge_allowed',
  'section_1_temp', 'section_2_temp', 'section_3_temp', 'section_4_temp', 'alcohol_sensor', 'load_kg', 'overload_status',
  'power_battery_error', 'cell_over_voltage_alarm', 'cell_low_voltage_alarm', 'battery_overheat_alarm', 'connector_overheat_alarm',
  'cell_temp_alarm', 'battery_overcharge', 'overall_over_voltage_alarm', 'overall_low_voltage_alarm', 'battery_low_consistency_error',
  'short_circuit_alarm', 'abnormal_stop', 'asr_eng_ctrl_active', 'asr_brake_ctrl_active', 'abs_active', 'ebs_brake_switch',
  'brake_pedal_position', 'abs_offroad_switch', 'asr_offroad_switch', 'asr_hill_holder_switch', 'traction_ctrl_ovr_switch',
  'acltr_interlock_switch', 'eng_ret_selection', 'abs_fully_operational', 'ebs_red_warning_lamp', 'abs_ebs_amber_warning_lamp',
  'atc_asr_info_signal', 'sa_brake_ctrl_device', 'halt_brake_switch', 'trailer_abs_status', 'tractor_trailer_abs_warning'
];

export class ParseError extends Error {}

const MAX_FRAME = 8192;

// Splits a stream into complete frames. Keeps the unfinished tail; drops bytes that cannot start a frame.
export function createFrameSplitter() {
  let buffer = '';
  return text => {
    buffer += text;
    const frames = [];
    for (;;) {
      const start = buffer.indexOf('BSTPL$');
      if (start < 0) { buffer = buffer.slice(-5); break; } // keep a possible partial "BSTPL$"
      const end = buffer.indexOf('#', start);
      if (end < 0) {
        buffer = buffer.slice(start);
        if (buffer.length > MAX_FRAME) buffer = buffer.slice(1); // no footer in time: resync on the next header
        break;
      }
      frames.push(buffer.slice(start, end + 1));
      buffer = buffer.slice(end + 1);
    }
    return frames;
  };
}

const int = (value, name, max = 2147483647) => {
  if (!/^\d+$/.test(value)) throw new ParseError(`${name} must be a whole number`);
  const n = Number(value);
  if (n > max) throw new ParseError(`${name} out of range`);
  return n;
};
// Odometer: whole number (V8.x firmware) or decimal with up to 3 places (SC_1_0 firmware, e.g. 54.294).
const odometer = value => {
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(value)) throw new ParseError('odometer must be a number (up to 3 decimals)');
  return Number(value);
};
const flag = (value, name) => { if (value !== '0' && value !== '1') throw new ParseError(`${name} must be 0 or 1`); return value === '1'; };
const decimal = (value, name, max) => {
  if (!/^\d{1,3}(\.\d+)?$/.test(value)) throw new ParseError(`${name} must be a decimal number`);
  const n = Number(value);
  if (n > max) throw new ParseError(`${name} out of range`);
  return n;
};

// Device date DDMMYY and time HHMMSS in the device's clock time (UTC + offsetMinutes; devices send UTC, so 0).
// Returns null when they are not a real date and time.
function deviceTime(d, t, offsetMinutes) {
  if (!/^\d{6}$/.test(d) || !/^\d{6}$/.test(t)) return null;
  const [day, month, year] = [d.slice(0, 2), d.slice(2, 4), d.slice(4, 6)].map(Number);
  const [h, m, s] = [t.slice(0, 2), t.slice(2, 4), t.slice(4, 6)].map(Number);
  const time = new Date(Date.UTC(2000 + year, month - 1, day, h, m, s));
  const valid = time.getUTCDate() === day && time.getUTCMonth() === month - 1 && time.getUTCHours() === h && time.getUTCMinutes() === m && time.getUTCSeconds() === s;
  return valid ? new Date(time.getTime() - offsetMinutes * 60000) : null;
}

export function parseFrame(frame, { utcOffsetMinutes = 0 } = {}) {
  if (frame.length > MAX_FRAME) throw new ParseError('frame too long');
  if (!/^BSTPL\$\d,[\x20-\x7e]*#$/.test(frame)) throw new ParseError('expected BSTPL$<type>,…# with printable characters');
  const f = frame.slice(0, -1).split(',');
  const packetType = Number(f[0].slice(6));
  if (!PACKET_TYPES[packetType]) throw new ParseError(`unknown packet type ${packetType}`);
  if (f.length < 22) throw new ParseError(`expected at least 22 fields, got ${f.length}`);
  if (!/^[A-Za-z0-9]{1,20}$/.test(f[1])) throw new ParseError('invalid Vehicle ID');
  if (f[2] !== 'A' && f[2] !== 'V') throw new ParseError('GPS validity must be A or V');
  if (f[6] !== 'N' && f[6] !== 'S') throw new ParseError('latitude direction must be N or S');
  if (f[8] !== 'E' && f[8] !== 'W') throw new ParseError('longitude direction must be E or W');
  if (!/^[\x20-\x7e]{1,16}$/.test(f[19])) throw new ParseError('invalid firmware version');
  const latitude = decimal(f[5], 'latitude', 90) * (f[6] === 'S' ? -1 : 1);
  const longitude = decimal(f[7], 'longitude', 180) * (f[8] === 'W' ? -1 : 1);
  if (!/^\d+(\.\d+)?$/.test(f[15])) throw new ParseError('internal battery voltage must be a number');

  // Vehicle block: "{" opens field 22; the last field is "L}" (live) or "H}" (history).
  let live = null, vehicleData = null, vehicleFieldCount = 0;
  const last = f[f.length - 1];
  if (f.length > 22) {
    if (!f[21].startsWith('{')) throw new ParseError('vehicle data must start with {');
    if (!/^[LH]\}$/.test(last)) throw new ParseError('packet must end with L} or H}');
    live = last[0] === 'L';
    const values = f.slice(21, -1);
    values[0] = values[0].slice(1);
    vehicleFieldCount = values.length;
    vehicleData = {};
    values.forEach((value, i) => { vehicleData[VEHICLE_FIELDS[i] ?? `field_${i + 22}`] = value; });
  } else if (/^[LH]\}$/.test(f[21])) {
    live = f[21][0] === 'L'; // short packet with no vehicle data: only the live/history flag follows the basic fields
  }

  return {
    deviceId: f[1].toUpperCase(),
    packetType,
    packetName: PACKET_TYPES[packetType],
    gpsValid: f[2] === 'A',
    deviceTime: deviceTime(f[3], f[4], utcOffsetMinutes),
    deviceClock: `${f[3]} ${f[4]}`.slice(0, 13),
    latitude, longitude,
    speedKmph: int(f[9], 'speed', 999),
    odometer: odometer(f[10]),
    heading: int(f[11], 'direction', 360),
    satellites: int(f[12], 'satellites', 99),
    gsmSignal: int(f[13], 'GSM signal', 99),
    boxOpen: flag(f[14], 'box open'),
    internalBatteryV: Number(f[15]),
    mainPower: flag(f[16], 'main power'),
    ignition: flag(f[17], 'ignition'),
    firmware: f[19],
    live,
    vehicleData,
    vehicleFieldCount
  };
}

const COLUMNS = ['device_id', 'protocol', 'packet_type', 'packet_name', 'session_id', 'received_at', 'device_time', 'device_clock', 'gps_valid',
  'latitude', 'longitude', 'speed_kmph', 'odometer', 'heading', 'satellites', 'gsm_signal', 'box_open', 'internal_battery_v',
  'main_power', 'ignition', 'firmware', 'live', 'vehicle_data'];

// One round trip: store the packet, then refresh the device's live row unless it already holds newer data.
export const STORE_SQL = `WITH p AS (
  INSERT INTO device_packets (${COLUMNS.join(', ')}, raw_frame)
  VALUES (${COLUMNS.map((_, i) => `$${i + 1}`).join(', ')}, $${COLUMNS.length + 1})
  RETURNING id, ${COLUMNS.join(', ')})
INSERT INTO device_live (device_id, packet_id, ${COLUMNS.slice(1).join(', ')}, updated_at)
SELECT device_id, id, ${COLUMNS.slice(1).join(', ')}, CURRENT_TIMESTAMP FROM p
ON CONFLICT (device_id) DO UPDATE SET packet_id=EXCLUDED.packet_id, ${COLUMNS.slice(1).map(c => `${c}=EXCLUDED.${c}`).join(', ')}, updated_at=CURRENT_TIMESTAMP
WHERE COALESCE(EXCLUDED.device_time, EXCLUDED.received_at) >= COALESCE(device_live.device_time, device_live.received_at)`;

export function storeParams(p, { sessionId, receivedAt, frame }) {
  return [p.deviceId, 'BSTPL', p.packetType, p.packetName, sessionId, receivedAt, p.deviceTime, p.deviceClock, p.gpsValid,
    p.latitude, p.longitude, p.speedKmph, p.odometer, p.heading, p.satellites, p.gsmSignal, p.boxOpen, p.internalBatteryV,
    p.mainPower, p.ignition, p.firmware, p.live, p.vehicleData === null ? null : JSON.stringify(p.vehicleData), frame];
}
