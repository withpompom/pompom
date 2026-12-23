---
id: qn4axcznt9
tags:
  - code/python
  - code/tools
---

## Symptom

Pressure readings from the gripper have been a mess for the last week. Values jump all over the place, sometimes negative, sometimes repeat the last few bytes from a previous read. Tom noticed it first when tuning the grasp controller - said the sensor output looked "like someone threw glitter at it". Checked the Arduino logs and the data being sent looks clean, so the problem is in the laptop receiving end.

## Cause

Found it: pyserial was doing partial reads. The sensor sends `P<ch><kPa>\n` frames but we weren't waiting for the newline properly. When the USB latency spiked, we'd read 6 bytes instead of the full message, buffer them, then on the next read we'd get the remainder plus the next frame and parse garbage. Also discovered we had the wrong baud rate in the Python code - was set to 9600 instead of 115200. Very silly.

This is basically the same class of problem as [[ROS 2 QoS mismatch]] where you don't realise the contract has broken until you see corrupted output.

## Framing fix

Implemented a proper line-based reader: accumulate bytes until we see `\n`, then parse. Added a timeout so we don't hang forever if the Arduino crashes mid-message.

```python
def read_pressure(self):
    line = b''
    while True:
        byte = self.ser.read(1)
        if not byte:
            raise TimeoutError("Serial read timeout")
        if byte == b'\n':
            break
        line += byte
    return self.parse_frame(line)
```

Fixed the baud rate config and verified it matches [[Serial protocol]]. Also added a checksum byte at the end of each frame so we can catch corruption. Tested with the pump running - still seeing [[Noise in pressure readings]] but at least now we're capturing real sensor values, not garbage concatenations.
