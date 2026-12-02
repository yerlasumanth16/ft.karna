-- ============================================
-- FT KARNAA BOOKING SYSTEM DATABASE
-- ============================================

CREATE DATABASE IF NOT EXISTS ft_karnaa;
USE ft_karnaa;

-- ============================================
-- ADMIN TABLE
-- ============================================

CREATE TABLE admins (
    id INT AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    username VARCHAR(50) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL,
    email VARCHAR(100),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO admins(full_name,username,password,email)
VALUES(
'Administrator',
'admin',
'admin123',
'admin@ftkarnaa.com'
);

-- ============================================
-- BOOKINGS TABLE
-- ============================================

CREATE TABLE bookings (

    id INT AUTO_INCREMENT PRIMARY KEY,

    reference_no VARCHAR(30) UNIQUE,

    full_name VARCHAR(100) NOT NULL,

    contact VARCHAR(20) NOT NULL,

    email VARCHAR(120) NOT NULL,

    event_type VARCHAR(100) NOT NULL,

    event_date DATE NOT NULL,

    event_time TIME NOT NULL,

    event_location TEXT,

    reels INT,

    amount DECIMAL(10,2),

    payment_method VARCHAR(50),

    payment_status ENUM(
        'Pending',
        'Paid',
        'Failed'
    ) DEFAULT 'Pending',

    booking_status ENUM(
        'Pending',
        'Confirmed',
        'Shooting Scheduled',
        'Editing',
        'Delivered',
        'Completed',
        'Cancelled'
    ) DEFAULT 'Pending',

    brief TEXT,

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP

);

-- ============================================
-- PAYMENTS TABLE
-- ============================================

CREATE TABLE payments(

    id INT AUTO_INCREMENT PRIMARY KEY,

    booking_id INT NOT NULL,

    transaction_id VARCHAR(100),

    payment_method VARCHAR(50),

    amount DECIMAL(10,2),

    payment_date DATETIME DEFAULT CURRENT_TIMESTAMP,

    status ENUM(
        'Pending',
        'Paid',
        'Failed'
    ) DEFAULT 'Pending',

    FOREIGN KEY (booking_id)
    REFERENCES bookings(id)
    ON DELETE CASCADE

);

-- ============================================
-- STATUS HISTORY
-- ============================================

CREATE TABLE status_history(

    id INT AUTO_INCREMENT PRIMARY KEY,

    booking_id INT NOT NULL,

    old_status VARCHAR(100),

    new_status VARCHAR(100),

    remarks TEXT,

    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (booking_id)
    REFERENCES bookings(id)
    ON DELETE CASCADE

);

-- ============================================
-- SAMPLE BOOKING
-- ============================================

INSERT INTO bookings(

reference_no,
full_name,
contact,
email,
event_type,
event_date,
event_time,
event_location,
reels,
amount,
payment_method,
payment_status,
booking_status,
brief

)

VALUES(

'FT-260001',

'Demo Customer',

'9876543210',

'demo@gmail.com',

'Birthday Shoot',

'2026-08-20',

'18:00:00',

'Tirupati',

2,

2999,

'Google Pay',

'Paid',

'Confirmed',

'Need cinematic birthday reel.'

);

-- ============================================
-- SAMPLE PAYMENT
-- ============================================

INSERT INTO payments(

booking_id,
transaction_id,
payment_method,
amount,
status

)

VALUES(

1,

'TXN123456',

'Google Pay',

2999,

'Paid'

);

-- ============================================
-- SAMPLE STATUS HISTORY
-- ============================================

INSERT INTO status_history(

booking_id,
old_status,
new_status,
remarks

)

VALUES(

1,

'Pending',

'Confirmed',

'Booking Approved'

);