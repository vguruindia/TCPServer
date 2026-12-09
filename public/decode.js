// Conversion of BSTPL vehicle (CAN) fields from the raw strings the device sends to values.
// Shared by the server (API responses) and the console (Field conversions page preview).
//
// Baseline: every field is hex → decimal (as instructed), except the VIN (text) and the gear position
// (documented codes). Suggestions are NOT applied until an administrator applies them; they record a
// likely scaling, a plausible range used to flag doubtful values, a confidence level and the reason.

export const FIELD_INFO = [
  // [name, protocol field #, description from the protocol document, hex digits]
  ['vehicle_speed', 22, 'Vehicle speed', 4], ['battery_pack_voltage', 23, 'Battery pack front total voltage', 4],
  ['battery_pack_current', 24, 'Battery pack front total current', 4], ['soc_power_battery', 25, 'SOC / power battery SOC', 2],
  ['total_mileage', 26, 'Total accumulation mileage', 8], ['gear_position', 27, 'Gear position', 2],
  ['left_charger_working_status', 28, 'Left charger system working status', 2], ['left_charger_failure_status', 29, 'Left charger system failure status', 2],
  ['left_charger_connection_status', 30, 'Left charger connection status', 2], ['right_charger_working_status', 31, 'Right charger system working status', 2],
  ['right_charger_failure_status', 32, 'Right charger system failure status', 2], ['right_charger_connection_status', 33, 'Right charger connection status', 2],
  ['water_temp_1_alarm', 34, 'Water temperature-1 alarm', 2], ['water_temp_2_alarm', 35, 'Water temperature-2 alarm', 2],
  ['abs_ebs_yellow_light_status', 36, 'ABS/EBS yellow warning light status', 2], ['battery_discharge_power', 37, 'Power battery real-time discharge power', 4],
  ['battery_charging_power', 38, 'Power battery real-time charging power', 4], ['battery_temp_1', 39, 'Battery temperature-1', 4],
  ['battery_temp_2', 40, 'Battery temperature-2', 2], ['battery_temp_3', 41, 'Battery temperature-3', 2], ['battery_temp_4', 42, 'Battery temperature-4', 2],
  ['soc', 43, 'SOC', 4], ['max_cell_voltage', 44, 'Max cell voltage with cell number for each parallel path', 4],
  ['min_cell_voltage', 45, 'Min cell voltage with cell number for each parallel path', 4], ['state_of_health', 46, 'State of health', 2],
  ['motor_temp', 47, 'Motor temperature', 2], ['range_to_empty', 48, 'Range (distance to empty)', 4], ['total_energy_consumed', 49, 'Total energy consumed', 8],
  ['time_to_full_charge', 50, 'Time to full charge (hrs/mins)', 2], ['charging_status', 51, 'Charging status', 2], ['vin', 52, 'VIN plate', 17],
  ['indoor_temp', 53, 'Indoor temperature', 4], ['outdoor_temp', 54, 'Outdoor temperature', 4], ['btms_coolant_out_temp', 55, 'BTMS coolant out temperature', 2],
  ['air_pressure_1', 56, 'Air pressure 1', 2], ['air_pressure_2', 57, 'Air pressure 2', 2], ['acc_pedal_pct', 58, 'Accelerator pedal input %', 2],
  ['brake_pedal_pct', 59, 'Brake pedal input %', 2], ['brake_pad_level', 60, 'Brake pad level indicator', 2], ['motor_temp_left', 61, 'Motor temperature left', 2],
  ['motor_rpm_left', 62, 'Left motor RPM', 4], ['v2g_temp_left', 63, 'V2G temperature left', 2], ['motor_temp_right', 64, 'Motor temperature right', 2],
  ['motor_rpm_right', 65, 'Right motor RPM', 4], ['v2g_temp_right', 66, 'V2G temperature right', 2], ['v2g_current_left', 67, 'V2G charging & discharging current left', 4],
  ['v2g_current_right', 68, 'V2G charging & discharging current right', 4], ['dcdc_output_voltage', 69, 'DCDC output voltage', 2], ['dcdc_input_voltage', 70, 'DCDC input voltage', 2],
  ['dcdc_temp', 71, 'DCDC temperature', 2], ['steering_inverter_input_voltage', 72, 'Steering inverter input voltage', 4],
  ['steering_inverter_output_current', 73, 'Steering inverter output current', 2], ['steering_motor_rpm', 74, 'Steering motor RPM', 2],
  ['air_compressor_inverter_input_voltage', 75, 'Air compressor inverter input voltage', 2], ['air_compressor_inverter_output_current', 76, 'Air compressor inverter output current', 2],
  ['air_compressor_motor_rpm', 77, 'Air compressor motor RPM', 2],
  ['battery_sub_pack_1_thermal_req', 78, '1# battery sub-pack thermal management requirement', 2], ['battery_sub_pack_2_thermal_req', 79, '2# battery sub-pack thermal management requirement', 2],
  ['battery_sub_pack_3_thermal_req', 80, '3# battery sub-pack thermal management requirement', 2], ['battery_sub_pack_4_thermal_req', 81, '4# battery sub-pack thermal management requirement', 2],
  ['btm_target_water_temp', 82, 'Battery thermal management target water temperature Tm', 2],
  ['battery_heat_pipe_1_open_req', 83, '1# battery heat pipe opening requirement', 2], ['battery_heat_pipe_2_open_req', 84, '2# battery heat pipe opening requirement', 2],
  ['battery_heat_pipe_3_open_req', 85, '3# battery heat pipe opening requirement', 2], ['battery_heat_pipe_4_open_req', 86, '4# battery heat pipe opening requirement', 2],
  ['btm_working_status', 87, 'Battery thermal management working status', 2], ['water_filling_pump_status', 88, 'Water filling pump status', 2],
  ['occupancy_1', 89, 'Occupancy', 2], ['occupancy_2', 90, 'Occupancy', 2], ['level_fault_flag', 91, 'Level fault flag code', 2],
  ['cooling_heating_fault_code', 92, 'Cooling/heating fault code', 2], ['liquid_level_1_alarm', 93, '1# liquid level sensor alarm', 2],
  ['water_circulation_fault', 94, 'Vehicle water circulation fault', 2], ['water_temp_sensor_1', 95, '1# water temperature sensor', 2],
  ['water_temp_sensor_2', 96, '2# water temperature sensor', 2], ['water_temp_sensor_3', 97, '3# water temperature sensor', 2],
  ['water_temp_sensor_4', 98, '4# water temperature sensor', 2], ['btm_target_water_temp_2', 99, 'Battery thermal management target water temperature Tm', 2],
  ['bus_undervoltage', 100, 'Bus undervoltage', 1], ['busbar_overvoltage', 101, 'Busbar overvoltage', 1], ['hv_precharge', 102, 'High pressure pre-charge', 1],
  ['lv24_undervoltage', 103, '24V low voltage undervoltage', 1], ['lv24_overvoltage', 104, '24V low voltage overvoltage', 1], ['compressor_failure', 105, 'Compressor failure', 1],
  ['water_pump_failure', 106, 'Water pump failure', 1], ['refrigeration_failure', 107, 'Refrigeration system failure', 1], ['defrost_sensor_failure', 108, 'Defrost sensor failure', 1],
  ['vehicle_can_comm_failure', 109, 'Vehicle CAN communication failure', 1], ['water_outlet_sensor_failure', 110, 'Water outlet sensor failure', 1],
  ['water_inlet_sensor_failure', 111, 'Water inlet sensor failure', 1], ['low_water_level_alarm', 112, 'Low water level alarm', 1], ['ptc_heater_failure', 113, 'PTC or heater failure', 1],
  ['fan_failure', 114, 'Fan failure', 1], ['relay_bonding_failure', 115, 'Relay bonding failure', 1], ['ptc_can_comm_failure', 116, 'PTC CAN communication failure', 1],
  ['cmp_can_comm_failure', 117, 'CMP CAN communication failure', 1], ['anti_freeze_protection', 118, 'Anti-freeze protection', 1],
  ['exhaust_temp_sensor_failure', 119, 'Exhaust temperature sensor failure', 1], ['exhaust_temp_protection', 120, 'Exhaust temperature protection', 1],
  ['can_subnet_comm_failure', 121, 'CAN subnet communication failure', 1], ['fault_marking_code', 122, 'Fault marking code', 2], ['high_voltage_value', 123, 'High voltage value', 2],
  ['low_voltage_value', 124, 'Low voltage value', 2], ['charging_allowed', 125, 'Is charging allowed', 2], ['discharge_allowed', 126, 'Is discharge allowed', 2],
  ['section_1_temp', 127, 'Section one temperature value', 2], ['section_2_temp', 128, 'Section two temperature value', 2], ['section_3_temp', 129, 'Section three temperature value', 2],
  ['section_4_temp', 130, 'Section four temperature value', 2], ['alcohol_sensor', 131, 'Alcohol sensor reading value', 4], ['load_kg', 132, 'Current load value in kg', 8],
  ['overload_status', 133, 'Overload status', 2], ['power_battery_error', 134, 'Power battery error', 2], ['cell_over_voltage_alarm', 135, 'Single cell over voltage alarm', 2],
  ['cell_low_voltage_alarm', 136, 'Single cell low voltage alarm', 2], ['battery_overheat_alarm', 137, 'Battery overheat alarm', 2], ['connector_overheat_alarm', 138, 'Connector overheat alarm', 2],
  ['cell_temp_alarm', 139, 'Cell temperature alarm', 2], ['battery_overcharge', 140, 'Power storage battery overcharge', 2], ['overall_over_voltage_alarm', 141, 'Overall over voltage alarm', 2],
  ['overall_low_voltage_alarm', 142, 'Overall low voltage alarm', 2], ['battery_low_consistency_error', 143, 'Power storage battery low consistency error', 2],
  ['short_circuit_alarm', 144, 'Short circuit alarm', 2], ['abnormal_stop', 145, 'Abnormal status and stop at the side', 2],
  ['asr_eng_ctrl_active', 146, 'ASR_ENG_ctrl_active', 2], ['asr_brake_ctrl_active', 147, 'ASR_brake_ctrl_active', 2], ['abs_active', 148, 'Anti_lock_braking_abs_Active', 2],
  ['ebs_brake_switch', 149, 'EBS_brake_switch', 2], ['brake_pedal_position', 150, 'Brake_pedal_position', 2], ['abs_offroad_switch', 151, 'ABS_offroad_switch', 2],
  ['asr_offroad_switch', 152, 'ASR_Offroad_switch', 2], ['asr_hill_holder_switch', 153, 'ASR_hill_holder_switch', 2], ['traction_ctrl_ovr_switch', 154, 'Traction_ctrl_ovr_switch', 2],
  ['acltr_interlock_switch', 155, 'Acltr_interlock_switch', 2], ['eng_ret_selection', 156, 'Eng_ret_selection', 2], ['abs_fully_operational', 157, 'ABS_fully_operational', 2],
  ['ebs_red_warning_lamp', 158, 'EBS_red_warning_lamp_State', 2], ['abs_ebs_amber_warning_lamp', 159, 'ABS_EBS_Amber_warning_lamp_state', 2],
  ['atc_asr_info_signal', 160, 'ATC_ASR_information_signal', 2], ['sa_brake_ctrl_device', 161, 'SA_of_ctrlling_device_for_brake_ctrl', 2], ['halt_brake_switch', 162, 'Halt_brake_switch', 2],
  ['trailer_abs_status', 163, 'Trailer_abs_status', 2], ['tractor_trailer_abs_warning', 164, 'Tractor_mounted_trailer_ABS_warning_signal', 2]
].map(([name, number, description, digits]) => ({ name, number, description, digits }));

const GEAR = { 1: 'P', 2: 'R', 3: 'N', 4: 'D', 5: 'B', 6: 'D1', 7: 'D2' };
const J1939_STATE = { 0: 'Off / passive', 1: 'On / active', 2: 'Error', 3: 'Not available' };
const hexRule = (extra = {}) => ({ type: 'hex', scale: 1, offset: 0, unit: '', min: null, max: null, invalid: [], enum: null, ...extra });

// Baseline applied today: hex → decimal, VIN as text, gear as documented.
export function baselineRule(name) {
  if (name === 'vin') return { ...hexRule(), type: 'text' };
  if (name === 'gear_position') return hexRule({ enum: GEAR });
  return hexRule();
}

const s = (rule, confidence, reason) => ({ ...hexRule(rule), confidence, reason });
const temp40 = reason => s({ offset: -40, unit: '°C', min: -40, max: 150, invalid: ['FF'] }, 'likely', reason ?? '1 °C per bit, offset −40 °C (GB/T 32960 and SAE J1939 temperature convention). FF = not available.');
const status = (why = 'Status code; meaning of each value is not documented. Kept as decimal.') => s({ invalid: ['FF'] }, 'unknown', why);
const alarm = s({ enum: { 0: 'No alarm', 1: 'Level 1', 2: 'Level 2', 3: 'Level 3' }, min: 0, max: 3, invalid: ['FF'] }, 'possible', 'GB/T 32960 alarm levels 0–3 assumed; not stated in the document.');
const failure = s({ enum: { 0: 'Normal', 1: 'Fault' }, min: 0, max: 1 }, 'likely', 'Single digit flag; 1 assumed to mean fault/active.');
const j1939 = s({ enum: J1939_STATE, min: 0, max: 3 }, 'possible', 'Looks like a SAE J1939 2-bit state (03 = not available). The document gives no length or meaning for fields 146–164.');

// Suggested conversions, checked against the document sample where possible.
export const SUGGESTIONS = {
  vehicle_speed: s({ scale: 0.1, unit: 'km/h', min: 0, max: 150, invalid: ['FFFF'] }, 'possible', 'GB/T 32960 uses 0.1 km/h. Sample "{2211" = 8721 → 872.1 km/h, implausible (sample may be dummy data). J1939 uses 1/256 km/h (→ 34.1 km/h). Check against GPS speed on real data.'),
  battery_pack_voltage: s({ scale: 0.1, unit: 'V', min: 0, max: 1000, invalid: ['FFFF'] }, 'possible', 'GB/T 32960 total voltage 0.1 V. Sample 01DC = 476 → 47.6 V, too low for a bus pack (~500–700 V); scale 1 V would give 476 V. Doubt: confirm scale.'),
  battery_pack_current: s({ scale: 0.1, offset: -1000, unit: 'A', min: -1000, max: 1000, invalid: ['FFFF'] }, 'likely', 'GB/T 32960 total current 0.1 A, offset −1000 A (negative = charging). Sample 276C = 10092 → 9.2 A, plausible.'),
  soc_power_battery: s({ unit: '%', min: 0, max: 100, invalid: ['FF'] }, 'likely', '1 % per bit. Sample 62 = 98 %, consistent with field 43 (97.3 %).'),
  total_mileage: s({ scale: 0.1, unit: 'km', min: 0, max: 9999999, invalid: ['FFFFFFFF'] }, 'possible', 'GB/T 32960 accumulated mileage 0.1 km. Sample 44332211 is a placeholder pattern; compare with the odometer field (11) on real data.'),
  gear_position: s({ enum: GEAR, min: 1, max: 7 }, 'confirmed', 'Codes given in the protocol document.'),
  left_charger_working_status: status(), left_charger_failure_status: status(), left_charger_connection_status: status(),
  right_charger_working_status: status(), right_charger_failure_status: status(), right_charger_connection_status: status(),
  water_temp_1_alarm: alarm, water_temp_2_alarm: alarm, abs_ebs_yellow_light_status: status(),
  battery_discharge_power: s({ scale: 0.1, unit: 'kW', min: 0, max: 500, invalid: ['FFFF'] }, 'possible', '0.1 kW assumed. Sample 0201 = 513 → 51.3 kW, plausible for a bus. Doubt: unit not documented.'),
  battery_charging_power: s({ scale: 0.1, unit: 'kW', min: 0, max: 500, invalid: ['FFFF'] }, 'possible', '0.1 kW assumed. Sample 0403 = 1027 → 102.7 kW, plausible for DC charging. Doubt: unit not documented.'),
  battery_temp_1: temp40('Offset −40 °C assumed. Doubt: this temperature has 4 hex digits while temperatures 2–4 have 2; sample 0001 → −39 °C is implausible. Possibly two bytes (value + sensor number).'),
  battery_temp_2: temp40(), battery_temp_3: temp40(), battery_temp_4: temp40(),
  soc: s({ scale: 0.1, unit: '%', min: 0, max: 100, invalid: ['FFFF'] }, 'likely', '0.1 % per bit (SOC can only be 0–100). Sample 03CD = 973 → 97.3 %, consistent with field 25 (98 %).'),
  max_cell_voltage: s({ scale: 0.001, unit: 'V', min: 1.5, max: 4.5, invalid: ['FFFF'] }, 'likely', '1 mV per bit. Sample 0CF1 = 3313 → 3.313 V, typical LFP cell. Doubt: the document says "with cell number" but only 4 hex digits are sent; the cell number seems missing.'),
  min_cell_voltage: s({ scale: 0.001, unit: 'V', min: 1.5, max: 4.5, invalid: ['FFFF'] }, 'likely', '1 mV per bit. Sample 0CED = 3309 → 3.309 V. Same doubt about the cell number as field 44.'),
  state_of_health: s({ unit: '%', min: 0, max: 100, invalid: ['FF'] }, 'likely', '1 % per bit. Sample 63 = 99 %.'),
  motor_temp: temp40('Offset −40 °C assumed. Sample 32 = 50 → 10 °C; without the offset 50 °C. Doubt: compare with left/right motor temperatures (61, 64).'),
  range_to_empty: s({ scale: 0.1, unit: 'km', min: 0, max: 1000, invalid: ['FFFF'] }, 'possible', '0.1 km assumed. Sample 079A = 1946 → 194.6 km, plausible for an e-bus; scale 1 km would give 1946 km (implausible).'),
  total_energy_consumed: s({ scale: 0.1, unit: 'kWh', min: 0, invalid: ['FFFFFFFF'] }, 'possible', '0.1 kWh assumed (sample 00000CBD = 3261 → 326.1 kWh). Doubt: unit not documented.'),
  time_to_full_charge: s({ unit: 'min', min: 0, max: 600, invalid: ['FF'] }, 'unknown', 'Document says "hrs/mins" in one byte. Sample 22 = 34. Doubt: hours or minutes, or a packed hours/minutes value.'),
  charging_status: status('Charging status code (GB/T 32960: 1 parking charging, 2 driving charging, 3 not charging, 4 charging complete). Not confirmed by the document.'),
  vin: s({ type: 'text' }, 'confirmed', 'VIN is sent as text.'),
  indoor_temp: s({ scale: 0.1, unit: '°C', min: -40, max: 80, invalid: ['FFFF'] }, 'unknown', 'No convention found. Sample 0322 = 802 → 80.2 °C with 0.1 °C (too hot), or bytes 03/22 = 34 °C. Doubt: needs real data with a known cabin temperature.'),
  outdoor_temp: s({ scale: 0.1, unit: '°C', min: -40, max: 70, invalid: ['FFFF'] }, 'unknown', 'No convention found. Sample 5544 is a placeholder pattern. Doubt: needs real data.'),
  btms_coolant_out_temp: temp40(),
  air_pressure_1: s({ scale: 8, unit: 'kPa', min: 0, max: 1200, invalid: ['FF'] }, 'possible', 'SAE J1939 brake air pressure 8 kPa per bit. Sample 68 = 104 → 832 kPa (8.3 bar), typical for bus air brakes.'),
  air_pressure_2: s({ scale: 8, unit: 'kPa', min: 0, max: 1200, invalid: ['FF'] }, 'possible', 'Same as air pressure 1.'),
  acc_pedal_pct: s({ scale: 0.4, unit: '%', min: 0, max: 100, invalid: ['FF'] }, 'possible', 'SAE J1939 pedal position 0.4 % per bit (FA = 100 %). Sample 20 = 32 → 12.8 %. Scale 1 would give 32 % (values above 64 hex would then exceed 100 %).'),
  brake_pedal_pct: s({ scale: 0.4, unit: '%', min: 0, max: 100, invalid: ['FF'] }, 'possible', 'Same convention as the accelerator pedal.'),
  brake_pad_level: status(),
  motor_temp_left: temp40(), motor_temp_right: temp40(),
  motor_rpm_left: s({ unit: 'rpm', min: 0, max: 15000, invalid: ['FFFF'] }, 'possible', '1 rpm per bit. Sample 2AF8 = 11000 rpm. Doubt: GB/T 32960 uses an offset of −20000 rpm (allows reverse); check while the bus is stopped (should be 0).'),
  motor_rpm_right: s({ unit: 'rpm', min: 0, max: 15000, invalid: ['FFFF'] }, 'possible', 'Same as left motor RPM.'),
  v2g_temp_left: temp40(), v2g_temp_right: temp40(),
  v2g_current_left: s({ scale: 0.1, unit: 'A', invalid: ['FFFF'] }, 'unknown', 'Scale and sign not documented (charging and discharging may need an offset). Sample 0000.'),
  v2g_current_right: s({ scale: 0.1, unit: 'A', invalid: ['FFFF'] }, 'unknown', 'Scale and sign not documented. Sample 0033 = 51.'),
  dcdc_output_voltage: s({ scale: 0.2, unit: 'V', min: 0, max: 40, invalid: ['FF'] }, 'possible', '0.2 V per bit assumed: sample 8A = 138 → 27.6 V, the usual output of a 24 V system. Doubt: not documented.'),
  dcdc_input_voltage: s({ scale: 4, unit: 'V', min: 0, max: 1000, invalid: ['FF'] }, 'possible', 'One byte cannot hold a high-voltage reading directly; 4 V per bit gives 9E = 158 → 632 V, in line with a bus HV pack. Doubt: not documented.'),
  dcdc_temp: temp40(),
  steering_inverter_input_voltage: s({ unit: 'V', min: 0, max: 1000, invalid: ['FFFF'] }, 'possible', '1 V per bit. Sample 01DA = 474 V, plausible HV input.'),
  steering_inverter_output_current: s({ unit: 'A', invalid: ['FF'] }, 'unknown', 'Scale not documented.'),
  steering_motor_rpm: s({ unit: 'rpm', invalid: ['FF'] }, 'unknown', 'One byte for an RPM: a scale (e.g. ×10 or ×100) is probably needed. Not documented.'),
  air_compressor_inverter_input_voltage: s({ scale: 5, unit: 'V', min: 0, max: 1000, invalid: ['FF'] }, 'unknown', 'One byte for an HV voltage: 5 V per bit gives 77 = 119 → 595 V. Guess only.'),
  air_compressor_inverter_output_current: s({ unit: 'A', invalid: ['FF'] }, 'unknown', 'Scale not documented.'),
  air_compressor_motor_rpm: s({ scale: 10, unit: 'rpm', invalid: ['FF'] }, 'unknown', 'One byte for an RPM: ×10 gives 96 = 150 → 1500 rpm. Guess only.'),
  battery_sub_pack_1_thermal_req: status(), battery_sub_pack_2_thermal_req: status(), battery_sub_pack_3_thermal_req: status(), battery_sub_pack_4_thermal_req: status(),
  btm_target_water_temp: temp40('Offset −40 °C assumed. Sample B3 = 179 → 139 °C is implausible for coolant; doubt: may use 0.5 °C per bit or no offset. Field 99 repeats this description.'),
  battery_heat_pipe_1_open_req: status(), battery_heat_pipe_2_open_req: status(), battery_heat_pipe_3_open_req: status(), battery_heat_pipe_4_open_req: status(),
  btm_working_status: status(), water_filling_pump_status: status(),
  occupancy_1: status('Doubt: "Occupancy" appears twice (89 and 90) with no explanation (count? seat sensor? front/rear?).'),
  occupancy_2: status('Doubt: duplicate of field 89 in the document.'),
  level_fault_flag: status(), cooling_heating_fault_code: status(), liquid_level_1_alarm: alarm, water_circulation_fault: status(),
  water_temp_sensor_1: temp40('Offset −40 °C assumed. Sample C1 = 193 → 153 °C is implausible; doubt: scale not documented.'),
  water_temp_sensor_2: temp40('Same doubt as water temperature sensor 1.'), water_temp_sensor_3: temp40('Same doubt as water temperature sensor 1.'),
  water_temp_sensor_4: temp40('Same doubt as water temperature sensor 1.'),
  btm_target_water_temp_2: temp40('Doubt: same description as field 82 ("target water temperature Tm"); one of them may be mislabelled.'),
  fault_marking_code: status(),
  high_voltage_value: s({ unit: '', invalid: ['FF'] }, 'unknown', 'Meaning unclear (a high-voltage reading in one byte? or highest cell/probe number?).'),
  low_voltage_value: s({ unit: '', invalid: ['FF'] }, 'unknown', 'Meaning unclear, as for field 123.'),
  charging_allowed: s({ enum: { 0: 'No', 1: 'Yes' }, invalid: ['FF'] }, 'possible', '1 assumed to mean allowed. Sample 01.'),
  discharge_allowed: s({ enum: { 0: 'No', 1: 'Yes' }, invalid: ['FF'] }, 'possible', '1 assumed to mean allowed. Sample 01.'),
  section_1_temp: temp40(), section_2_temp: temp40(), section_3_temp: temp40(), section_4_temp: temp40(),
  alcohol_sensor: s({ invalid: ['FFFF'] }, 'unknown', 'Units and scale of the alcohol sensor not documented. Sample 59D8 = 23000.'),
  load_kg: s({ unit: 'kg', min: 0, max: 30000, invalid: ['FFFFFFFF'] }, 'possible', 'Document says "in kg", so 1 kg per bit. Sample 11223344 is a placeholder pattern.'),
  overload_status: status(), power_battery_error: status(),
  cell_over_voltage_alarm: alarm, cell_low_voltage_alarm: alarm, battery_overheat_alarm: alarm, connector_overheat_alarm: alarm, cell_temp_alarm: alarm,
  battery_overcharge: alarm, overall_over_voltage_alarm: alarm, overall_low_voltage_alarm: alarm, battery_low_consistency_error: alarm, short_circuit_alarm: alarm,
  abnormal_stop: status(),
  brake_pedal_position: s({ scale: 0.4, unit: '%', min: 0, max: 100, invalid: ['FF'] }, 'possible', 'SAE J1939 brake pedal position 0.4 % per bit; FF = not available (as in the sample).'),
  eng_ret_selection: s({ scale: 0.4, unit: '%', invalid: ['FF'] }, 'unknown', 'SAE J1939 engine retarder selection is 0.4 % per bit; FF = not available. Not confirmed.'),
  sa_brake_ctrl_device: s({ invalid: ['FF'] }, 'possible', 'SAE J1939 source address of the controlling device; FF = not available. Keep as decimal.')
};
for (const name of ['bus_undervoltage','busbar_overvoltage','hv_precharge','lv24_undervoltage','lv24_overvoltage','compressor_failure','water_pump_failure',
  'refrigeration_failure','defrost_sensor_failure','vehicle_can_comm_failure','water_outlet_sensor_failure','water_inlet_sensor_failure','low_water_level_alarm',
  'ptc_heater_failure','fan_failure','relay_bonding_failure','ptc_can_comm_failure','cmp_can_comm_failure','anti_freeze_protection','exhaust_temp_sensor_failure',
  'exhaust_temp_protection','can_subnet_comm_failure']) SUGGESTIONS[name] = failure;
for (const name of ['asr_eng_ctrl_active','asr_brake_ctrl_active','abs_active','ebs_brake_switch','abs_offroad_switch','asr_offroad_switch','asr_hill_holder_switch',
  'traction_ctrl_ovr_switch','acltr_interlock_switch','abs_fully_operational','ebs_red_warning_lamp','abs_ebs_amber_warning_lamp','atc_asr_info_signal',
  'halt_brake_switch','trailer_abs_status','tractor_trailer_abs_warning']) SUGGESTIONS[name] = j1939;

// Converts one raw value. status: ok | not_available | out_of_range | invalid | missing.
export function decodeValue(raw, rule) {
  if (raw === undefined || raw === null || raw === '') return { raw: raw ?? null, value: null, label: null, unit: rule.unit || '', status: 'missing' };
  const unit = rule.unit || '';
  const text = String(raw);
  if (rule.invalid?.some(v => v.toUpperCase() === text.toUpperCase())) return { raw: text, value: null, label: 'Not available', unit, status: 'not_available' };
  if (rule.type === 'text') return { raw: text, value: text, label: null, unit, status: 'ok' };
  if (!/^[0-9A-Fa-f]{1,12}$/.test(text)) return { raw: text, value: null, label: null, unit, status: 'invalid' };
  const n = Number.parseInt(text, 16);
  const value = Math.round((n * (rule.scale ?? 1) + (rule.offset ?? 0)) * 1e6) / 1e6;
  const label = rule.enum?.[String(n)] ?? null;
  const out = (rule.min !== null && rule.min !== undefined && value < rule.min) || (rule.max !== null && rule.max !== undefined && value > rule.max);
  return { raw: text, value, label, unit, status: out ? 'out_of_range' : 'ok' };
}

// Converts all vehicle fields of one packet with the given rules (name → rule).
export function decodeVehicleData(vehicleData, rules) {
  if (!vehicleData) return null;
  const out = {};
  for (const [name, raw] of Object.entries(vehicleData)) out[name] = decodeValue(raw, rules[name] ?? baselineRule(name));
  return out;
}

// Validates and normalizes a rule sent by the console. Returns { rule } or { error }.
export function normalizeRule(input) {
  if (!input || typeof input !== 'object') return { error: 'Rule must be an object' };
  const type = input.type === 'text' ? 'text' : input.type === 'hex' ? 'hex' : null;
  if (!type) return { error: "type must be 'hex' or 'text'" };
  const num = (v, name, def) => {
    if (v === undefined || v === null || v === '') return { v: def };
    const n = Number(v);
    return Number.isFinite(n) ? { v: n } : { error: `${name} must be a number` };
  };
  const scale = num(input.scale, 'scale', 1), offset = num(input.offset, 'offset', 0), min = num(input.min, 'min', null), max = num(input.max, 'max', null);
  for (const r of [scale, offset, min, max]) if (r.error) return { error: r.error };
  if (scale.v === 0) return { error: 'scale cannot be 0' };
  if (min.v !== null && max.v !== null && min.v > max.v) return { error: 'min must not exceed max' };
  const invalid = (Array.isArray(input.invalid) ? input.invalid : String(input.invalid ?? '').split(/[\s,]+/)).filter(Boolean).map(v => String(v).toUpperCase());
  if (invalid.some(v => !/^[0-9A-Z]{1,17}$/.test(v)) || invalid.length > 10) return { error: 'Not-available values must be up to 10 hex strings, e.g. FF, FFFF' };
  let enumMap = null;
  if (input.enum && typeof input.enum === 'object' && Object.keys(input.enum).length) {
    enumMap = {};
    for (const [k, v] of Object.entries(input.enum)) {
      if (!/^\d{1,10}$/.test(k) || typeof v !== 'string' || !v.trim() || v.length > 40) return { error: 'Value names must map decimal numbers to text up to 40 characters' };
      enumMap[k] = v.trim();
    }
    if (Object.keys(enumMap).length > 64) return { error: 'At most 64 value names' };
  }
  const unit = typeof input.unit === 'string' ? input.unit.trim().slice(0, 16) : '';
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
  return { rule: { type, scale: scale.v, offset: offset.v, unit, min: min.v, max: max.v, invalid, enum: enumMap, note } };
}
