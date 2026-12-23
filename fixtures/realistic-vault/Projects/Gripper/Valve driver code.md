## Wiring assumptions

Two solenoids, one for open and one for close. Each gate driven through a MOSFET (using IRF540N, overkill but robust). PWM signal from pins 9 and 10 on the Arduino Nano. Supply is 12V for the solenoids, logic side 5V. Diodes across the solenoid coils pointing back to supply (1N4007).

Pressure sensors wired into A0 and A1 with the divider network from [[Sensor 接线]]. The [[Control loop]] runs at 200 Hz and needs clean signal.

## Code

```cpp
#define VALVE_OPEN 9
#define VALVE_CLOSE 10

void setup() {
  pinMode(VALVE_OPEN, OUTPUT);
  pinMode(VALVE_CLOSE, OUTPUT);
  digitalWrite(VALVE_OPEN, LOW);
  digitalWrite(VALVE_CLOSE, LOW);
  delay(100);  // Let outputs settle
  TCCR1A = 0b10100000;  // Fast PWM, OC1A OC1B
  TCCR1B = 0b00001001;  // 1x prescaler, 31.25 kHz
}

void setValve(int valve_pin, int pwm) {
  analogWrite(valve_pin, constrain(pwm, 0, 255));
}
```

Both solenoids should start de-energised. The [[Control loop]] sends PWM commands based on the learned model, piping through serial from the Pi.

## Bug on reset

The AVR doesn't reset the PWM output register on power-on if the pin was previously set high. So if the gripper was holding pressure and power cycled, the valve would stay partially open during startup - valves would hiss, pressure drift, and the first few seconds of a run were ruined.

Fixed by explicit `digitalWrite(VALVE_OPEN, LOW); digitalWrite(VALVE_CLOSE, LOW);` in setup and a 100ms delay for the FET gate to fully discharge. Also added a safety function that zeroes both PWM channels before any motion command runs.

This cost us half an afternoon on a test day. Need to document this for [[gripper serial bug]] when Marta sets up the next board.

#project/gripper #hardware
