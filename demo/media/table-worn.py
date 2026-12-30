import sand3d as s3d
import random

def cosy_jungle_walnut_table(seed=0):
    s3d.facets(10, smooth=False)
    ground = bare_ground(seed=seed + 1)
    top = s3d.at(plank_top(seed=seed + 2), z=690)
    left = s3d.at(left_leg(seed=seed + 3), x=-365, y=-15, z=35)
    right = s3d.at(right_leg(seed=seed + 4), x=365, y=-10, z=35)
    rear = s3d.at(rear_leg(seed=seed + 5), x=-15, y=285, z=35)
    return s3d.assembly('cosy_jungle_walnut_table', ground, top, left, right, rear)

def bare_ground(seed=1, width=1400, depth=1100, height=40):
    outline = s3d.poly([(-width / 2, -depth * 0.4), (-width * 0.36, -depth * 0.46), (-width * 0.12, -depth / 2), (width * 0.29, -depth * 0.44), (width / 2, -depth * 0.22), (width * 0.49, depth * 0.22), (width * 0.29, depth * 0.46), (-width * 0.22, depth / 2), (-width * 0.46, depth * 0.19), (-width / 2, -depth * 0.19)])
    soil = s3d.extrude('bounded_bare_earth', outline, height)
    s3d.material(soil, 'soil', color='#8d7059', roughness=0.95)
    patches = []
    for x, y, w, d in [(-470, -130, 170, 90), (-190, 170, 210, 65), (170, -190, 180, 70), (460, 120, 160, 100), (50, 330, 230, 60)]:
        patch = s3d.at(earth_patch(seed=seed + len(patches) + 10, w=w, d=d), x=x, y=y, z=height - 1)
        patches.append(patch)
    return s3d.group('bare_ground', soil, patches)

def earth_patch(seed=11, w=190, d=70):
    patch = s3d.extrude('muted_earth_facet', s3d.poly([(-w / 2, -d * 0.12), (-w * 0.22, -d / 2), (w * 0.32, -d * 0.3), (w / 2, d * 0.12), (w * 0.1, d / 2), (-w * 0.38, d * 0.2)]), 2)
    s3d.material(patch, 'soil', color='#a18a6c', roughness=0.95)
    return patch

def plank_top(seed=2, width=1120, depth=620, height=60, gap=7):
    boards = []
    for i in range(4):
        board = s3d.at(walnut_plank(seed=seed + 10 + i, width=width - 12, depth=(depth - 3 * gap) / 4), y=(i - 1.5) * (depth + gap) / 4, z=2)
        boards.append(board)
    return s3d.group('plank_top', boards)

def walnut_plank(seed=12, width=1108, depth=149, height=50):
    board = s3d.extrude('honey_brown_plank', s3d.rect(width, depth, chamfer=5), height)
    s3d.material(board, 'walnut', color='#b98050', roughness=0.8)
    marks = []
    for x, y, length in [(-360, -22, 145), (-120, 18, 210), (170, -12, 170), (370, 15, 115)]:
        mark = s3d.at(wood_mark(seed=seed + 20, length=length), x=x, y=y, z=height + 0.2)
        marks.append(mark)
    return s3d.group('walnut_plank', board, marks)

def wood_mark(seed=32, length=170, width=7):
    mark = s3d.extrude('subtle_dark_wood_grain', s3d.poly([(-length / 2, 0), (-length * 0.12, -width / 2), (length * 0.32, -width * 0.2), (length / 2, 0), (length * 0.1, width / 2), (-length * 0.25, width * 0.2)]), 0.6)
    s3d.material(mark, 'walnut', color='#805333', roughness=0.9)
    return mark

def left_leg(seed=3, height=655, foot_w=112, foot_d=100, top_w=145, top_d=125, lean=22):
    leg = s3d.loft('stout_left_leg', s3d.station(0, foot_w, foot_d, x=-lean, n=4), s3d.station(height * 0.48, foot_w * 0.85, foot_d * 0.9, x=0, n=4), s3d.station(height, top_w, top_d, x=lean, n=4))
    s3d.material(leg, 'walnut', color='#a96e45', roughness=0.85)
    return leg

def right_leg(seed=4, height=655, foot_w=105, foot_d=98, top_w=140, top_d=120, lean=-20):
    leg = s3d.loft('stout_right_leg', s3d.station(0, foot_w, foot_d, x=lean, n=4), s3d.station(height * 0.48, foot_w * 0.9, foot_d * 0.94, x=0, n=4), s3d.station(height, top_w, top_d, x=lean, n=4))
    s3d.material(leg, 'walnut', color='#bd8251', roughness=0.85)
    return leg

def rear_leg(seed=5, height=655, foot_w=100, foot_d=100, top_w=130, top_d=110, lean=-25):
    leg = s3d.loft('stout_rear_leg', s3d.station(0, foot_w, foot_d, y=lean, n=4), s3d.station(height * 0.48, foot_w * 0.9, foot_d * 0.9, y=0, n=4), s3d.station(height, top_w, top_d, y=-lean, n=4))
    s3d.material(leg, 'walnut', color='#a56b43', roughness=0.85)
    return leg
