---
id: hgmzaq74r5
tags:
  - project/gripper
  - hardware
---

# Sensor 接线

## Pinout

Pressure sensors connect to ADC pins. We're using two sensors on the gripper fingers - both identical 0-5V analogue output. Wiring:

| Sensor | Power | Ground | Signal |
|--------|-------|--------|--------|
| Finger 1 | 5V | GND | A0 |
| Finger 2 | 5V | GND | A1 |

Red wire to 5V rail, black to ground, yellow signal to ADC. 很直接，但要小心别接反了。也要确认 Arduino 的 ADC 参考是 5V。

## 分压

这里的问题是 Arduino 的 ADC input 最大是 3.3V，但传感器输出 5V。需要分压电阻。

用标准的两个电阻分压：
- R1 (to 5V): 10kΩ
- R2 (to GND): 6.8kΩ

Output 在两个电阻之间接到 ADC pin。理论上 Vout = 5V × (6.8 / 16.8) ≈ 2.02V，but 实际因为 ADC input impedance 会有点偏离。测一下就知道。

> [!tip]
> 焊接分压网络的时候直接做在 sensor 的接头上，而不是 main board，这样可以避免长信号线上的干扰。

参见 [[传感器标定|传感器]] 了解具体的标定步骤，那里有校正公式。

## Noise

最开始读数抖动厉害，尤其是在 valve driver 运行的时候。发现是 solenoid 开启瞬间的 EMI。解决方案：0.1µF ceramic capacitor 直接焊在 sensor 的 5V 和 GND 脚之间，尽可能靠近 sensor 本体。

噪声从 ±200 LSB 降到 ±10 LSB。还有一个 low-pass filter 在软件端，但硬件滤波才是关键。

也要确保 [[Valve driver code]] 里的 PWM frequency 不会和 ADC 的 timing 冲突 - 现在用 1kHz 可以，以前的 bug 在 reset 时 valve 会意外开启，现在修了。

接线完成后再跑一遍 [[传感器标定|传感器]] 的校正流程，两个 sensor 的 gain 可能略有不同。
