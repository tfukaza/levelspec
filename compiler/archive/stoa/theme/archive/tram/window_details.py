"""Side glazing profiles derived from the Kowloon hosted-window and sash kits."""
import math


def add_side_glazing(group, section, mesh, box, lathe, rubber, gunmetal, nickel):
    def contour(y0,y1,z0,z1,inset,radius):
        corners=((y1-inset-radius,z1-inset-radius,0),
                 (y0+inset+radius,z1-inset-radius,90),
                 (y0+inset+radius,z0+inset+radius,180),
                 (y1-inset-radius,z0+inset+radius,270))
        return [(cy+radius*math.cos(math.radians(angle+step)),
                 cz+radius*math.sin(math.radians(angle+step)))
                for cy,cz,angle in corners for step in (0,45,90)]

    def gasket(side,y0,y1,z0,z1):
        # The feather edge lands on the existing glass 12 mm behind the side.
        # Broader radii on the inner steps close the four small corner lands.
        profiles=((-0.001,.003,.0008),(.004,.008,.0045),
                  (.008,.014,.0045),(.011,.021,.002),(.018,.031,-.0116))
        points=[]
        for inset,radius,depth in profiles:
            for y,z in contour(y0,y1,z0,z1,inset,radius):
                points.append((side*(section(z)[0]+depth),y,z))
        faces=[]
        count=len(points)//len(profiles)
        for row in range(len(profiles)-1):
            for i in range(count):
                a=row*count+i
                b=row*count+(i+1)%count
                faces.append((a,b,b+count,a+count))
        obj=mesh("Side glazing • anodised setting channel and moulded EPDM return",
                 points,faces,rubber,group)
        obj.data.materials.append(gunmetal)
        for polygon in obj.data.polygons:
            if polygon.index<2*count:
                polygon.material_index=1

    def sill(side,start,end,z):
        # A sloping extrusion empties through two actual slots in its face.
        # The black back of the 9 mm pocket remains visible at glancing angles.
        y0,y1=start+.014,end-.014
        stations=(y0,y0+.053,y0+.093,y1-.093,y1-.053,y1)
        profile=((.002,-.001),(.014,-.005),(.017,-.008),(.017,-.015),
                 (.017,-.022),(.015,-.027),(.002,-.030))
        points=[(side*(section(z+height)[0]+depth),y,z+height)
                for y in stations for depth,height in profile]
        length=len(profile)
        faces=[tuple(reversed(range(length))),tuple(range(len(points)-length,len(points)))]
        recess=[]
        for span in range(len(stations)-1):
            for band in range(length-1):
                i=span*length+band
                surface=(i,i+length,i+length+1,i+1)
                if span in (1,3) and band==3:
                    back=[]
                    for index in surface:
                        x,y,h=points[index]
                        back.append(len(points))
                        points.append((x-side*.009,y,h))
                    for k in range(4):
                        j=(k+1)%4
                        faces.append((surface[k],surface[j],back[j],back[k]))
                    recess.append(len(faces))
                    faces.append(tuple(back))
                else:
                    faces.append(surface)
        obj=mesh("Side glazing • drained sill with two recessed weep ports",
                 points,faces,gunmetal,group)
        obj.data.materials.append(rubber)
        for index in recess:
            obj.data.polygons[index].material_index=1

    def hopper(side,y0,y1,head):
        # Fixed vision pane below a short closed upper ventilator. The axle and
        # keeper sit on the saloon side so the leaf can tip in for ventilation.
        meeting=head-.245
        face=section(meeting)[0]
        def extrusion(name,d0,d1,a,b,lo,hi,finish):
            x0,x1=sorted((side*(face+d0),side*(face+d1)))
            box(name,(x0,x1,a,b,lo,hi),finish,group)
        extrusion("Upper hopper • transom seal",-.024,.002,y0+.011,y1-.011,
                  meeting-.008,meeting+.010,rubber)
        extrusion("Upper hopper • rail cap",-.021,.005,y0+.019,y1-.019,
                  meeting-.003,meeting+.005,gunmetal)
        for edge in (y0+.020,y1-.020):
            extrusion("Upper hopper • inboard sliding seal",-.026,-.0125,
                      edge-.005,edge+.005,meeting+.010,head-.010,rubber)
        for center in (y0+.128,y1-.128):
            extrusion("Upper hopper • hinge foot",-.033,-.018,
                      center-.027,center+.027,meeting-.015,meeting+.009,gunmetal)
            lathe("Upper hopper • hinge knuckle",(side*(face-.031),center,meeting+.006),
                  [(-.022,.0055),(.022,.0055)],nickel,group,axis="Y",segments=8)
        center=(y0+y1)/2
        extrusion("Upper hopper • latch plinth",-.032,-.013,center-.040,center+.040,
                  head-.052,head-.019,gunmetal)
        extrusion("Upper hopper • catch tongue",-.036,-.024,center-.009,center+.009,
                  head-.034,head-.009,nickel)
        extrusion("Upper hopper • folding paddle latch",-.045,-.032,center-.041,center+.013,
                  head-.048,head-.035,nickel)

    for side in (-1,1):
        # The west centre is the double-leaf doorway. The return glazing at
        # both ends belongs to the wraparound windscreen and its folded sill.
        spans=[(-2.45,-1.46),(1.46,2.45)]
        if side==1:
            spans.extend(((-1.40,-.54),(-.49,.49),(.54,1.40)))
        for bottom,top in ((1.46,2.54),(4.40,5.73)):
            for y0,y1 in spans:
                gasket(side,y0,y1,bottom,top)
                sill(side,y0,y1,bottom)
                # Diagonally opposite hoppers keep one vent visible when the
                # parked boarding door leaves cover the west fixed bays.
                if bottom>4 and side*(y0+y1)/2< -1.5:
                    hopper(side,y0,y1,top)
