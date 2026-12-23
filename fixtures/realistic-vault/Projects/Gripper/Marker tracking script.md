---
status: in progress
---

## What it does

Tracks coloured markers on the soft finger using OpenCV and outputs bend angle in real time. Two markers per finger - one at the base, one at the tip. The script does circle detection on HSV-thresholded frames, calculates the angle between centroids, and logs it to CSV. Runs at about 30 fps which is fine for our purposes (the [[Finger tracking camera]] can do 60 but we don't need it). 

Output gets fed into the controller to compensate for [[Hysteresis in finger bend]]. Still rough but better than nothing.

- [x] Get basic tracking working
- [x] Add timestamp logging
- [ ] Handle marker occlusion properly

## Code

```python
import cv2
import numpy as np
from collections import deque
import csv
from datetime import datetime

cap = cv2.VideoCapture(0)
cap.set(cv2.CAP_PROP_FPS, 30)

lower_red = np.array([0, 100, 100])
upper_red = np.array([10, 255, 255])

csv_file = open(f'bend_angle_{datetime.now().isoformat()}.csv', 'w')
writer = csv.writer(csv_file)
writer.writerow(['timestamp', 'angle_deg'])

while True:
    ret, frame = cap.read()
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    mask = cv2.inRange(hsv, lower_red, upper_red)
    
    circles = cv2.HoughCircles(mask, cv2.HOUGH_GRADIENT, 1, 50, param1=50, param2=30, minRadius=5, maxRadius=30)
    
    if circles is not None:
        circles = np.uint16(np.around(circles))
        if len(circles[0]) >= 2:
            c1, c2 = circles[0][0], circles[0][1]
            angle = np.degrees(np.arctan2(c2[1]-c1[1], c2[0]-c1[0]))
            writer.writerow([datetime.now().isoformat(), angle])
    
    if cv2.waitKey(1) & 0xFF == ord('q'):
        break

cap.release()
csv_file.close()
cv2.destroyAllWindows()
```

## Known bugs

When the finger bends past 60-70 degrees the markers start to overlap in the image, and the circle detector gets confused - sometimes detects one blurry circle instead of two, or picks up noise. Tried dilating the mask but it makes it worse. The workaround for now is just marking those tests as bad data. Should probably switch to aruco markers or at least add a size filter, but that's a job for later. #project/gripper #todo
